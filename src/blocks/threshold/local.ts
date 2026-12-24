import type { Area, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import type { Measured } from '../shared/measured.ts'
import { type Context, type NumberSamples, oneComponent, pixelImage, stepKey } from '../step.ts'

const radius = 15
const count = (2 * radius + 1) ** 2

// Reflect without repeating the edge, even for a page narrower than the radius.
function reflect(i: number, size: number) {
  if (size === 1) return 0
  const period = 2 * (size - 1)
  const at = Math.abs(i) % period
  return Math.min(at, period - at)
}

// A rolling sum and sum of squares per column. At most 961 samples enter either sum.
function sauvola(tile: Tile, area: Area, channel: number, range: number, output: NumberSamples) {
  const { data, channels, stride } = tile
  if (!(data instanceof Uint8Array || data instanceof Uint16Array))
    throw invalidInput('Use an 8 or 16 bit scan.')
  const n = area.width + 2 * radius
  const offsets = new Int32Array(n)
  const sums = new Float64Array(n)
  const squares = new Float64Array(n)
  const left = area.x - tile.x
  const top = area.y - tile.y
  for (let i = 0; i < n; i++)
    offsets[i] = reflect(left + i - radius, tile.width) * channels + channel
  const add = (row: number, sign: number) => {
    const start = reflect(row, tile.height) * stride
    for (let i = 0; i < n; i++) {
      const v = data[start + (offsets[i] ?? 0)] ?? 0
      sums[i] = (sums[i] ?? 0) + sign * v
      squares[i] = (squares[i] ?? 0) + sign * v * v
    }
  }
  for (let i = -radius; i < radius; i++) add(top + i, 1)
  for (let y = 0, k = 0; y < area.height; y++) {
    add(top + y + radius, 1)
    let sum = 0,
      square = 0
    for (let i = 0; i < 2 * radius; i++) {
      sum += sums[i] ?? 0
      square += squares[i] ?? 0
    }
    let at = (top + y) * stride + left * channels + channel
    for (let x = 0; x < area.width; x++, at += channels) {
      sum += sums[x + 2 * radius] ?? 0
      square += squares[x + 2 * radius] ?? 0
      const mean = sum / count
      const deviation = Math.sqrt(Math.max(0, square / count - mean * mean))
      output[k++] = (data[at] ?? 0) < mean * (1 + 0.2 * (deviation / range - 1)) ? 1 : 0
      sum -= sums[x] ?? 0
      square -= squares[x] ?? 0
    }
    add(top + y - radius, -1)
  }
}

export function local(
  { image, channel, step, missing, component, range: levels }: Measured,
  values: OperationJsonObject,
  context: Context,
) {
  if (values.above !== undefined)
    throw invalidInput('Use "below": "local" alone or set two numeric levels.')
  if (
    !['uint8', 'uint16'].includes(image.type) ||
    missing.length ||
    component.whiteIsZero ||
    (levels && (levels[0] !== 0 || levels[1] !== (image.type === 'uint8' ? 255 : 65535))) ||
    (image.kind !== 'values' && image.kind !== 'color')
  )
    throw invalidInput(
      'Local threshold needs an 8 or 16 bit page without missing samples. Use a gray or color scan with dark ink.',
    )
  const range = image.type === 'uint8' ? 127.5 : 32767.5
  const mask = pixelImage(
    context,
    image,
    {
      key: stepKey(step, context, values),
      type: 'uint8',
      kind: 'mask',
      keep: true,
      reach: [radius, radius],
      scratch: 20,
    },
    (tile, area, output) => sauvola(tile, area, channel, range, output),
  )
  const made = oneComponent(step, mask, { id: 'mask', kind: 'scalar', missing: [] }, [0, 1])
  return {
    ...made,
    stored: 'uint8' as const,
    notes: [
      ...made.notes,
      'Local threshold marks dark ink with 1. Sauvola window 31 x 31, k = 0.2.',
    ],
  }
}
