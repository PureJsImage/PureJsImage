import { arrays, is64Bit } from '../../engine/tile.ts'
import type { Area, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { rangeOf } from '../shared/histogram.ts'
import { painter, shownChannels } from '../shared/paint.ts'
import {
  around,
  type Context,
  given,
  kindNames,
  ownImage,
  type Range,
  type Step,
  stepKey,
  under,
} from '../step.ts'

/**
 * Find the pixels of an object that have another object, the background or the image border within
 * `line` pixels. The result is 1 for an edge, row by row.
 */
export function findEdges(objects: Tile, { x, y, width, height }: Area, line: number) {
  const span = 2 * line + 1
  const { data, stride } = objects
  const left = objects.x - x + line
  const top = objects.y - y + line
  // Outside the image is background, so an object is closed at the border.
  // Signed and unsigned labels have the same equality test on their 64 bits.
  const Type = is64Bit(data) ? BigUint64Array : Float64Array
  const values = new Type(width + 2 * line)
  // For each column: rows in a line whose whole width holds the same object, and that object.
  const streaks = new Uint32Array(width)
  const owners = new Type(width)
  const own = new Type((line + 1) * width)
  const edges = new Uint8Array(width * height)
  for (let row = 0; row < height + 2 * line; row++) {
    const from = (row - top) * stride
    if (row >= top && row < top + objects.height) {
      if (is64Bit(values) && is64Bit(data))
        values.set(data.subarray(from, from + objects.width), left)
      else for (let i = 0; i < objects.width; i++) values[left + i] = Number(data[from + i])
    } else if (is64Bit(values)) values.fill(0n)
    else values.fill(0)
    let same = 0
    let last: number | bigint = 0
    for (let column = 0; column < values.length; column++) {
      const value = values[column] ?? 0
      same = value && value === last ? same + 1 : value ? 1 : 0
      last = value
      const to = column - 2 * line
      if (to < 0) continue
      streaks[to] = same < span ? 0 : value === owners[to] ? (streaks[to] ?? 0) + 1 : 1
      owners[to] = value
    }
    // Remember the middle column of each window until its last row is known.
    const offset = (row % (line + 1)) * width
    if (is64Bit(own) && is64Bit(values)) own.set(values.subarray(line, line + width), offset)
    else if (!is64Bit(own) && !is64Bit(values)) own.set(values.subarray(line, line + width), offset)
    const output = row - 2 * line
    if (output < 0) continue
    const middle = ((row - line) % (line + 1)) * width
    for (let i = 0; i < width; i++)
      if (own[middle + i] && (streaks[i] ?? 0) < span) edges[output * width + i] = 1
  }
  return edges
}

const byteRange: Range = [0, 255]

/** Draw the edges of a mask or of numbered objects on an earlier image. */
export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const objects = input.objects ?? input
  const { image, layout } = objects
  if (image.kind !== 'mask' && image.kind !== 'labels')
    throw invalidInput(
      `outline draws objects, and this image holds ${kindNames[image.kind]}. Use threshold or objects first.`,
    )
  const named = context.images.get(String(values.on))
  if (!named) throw invalidInput(`There is no earlier image named "${String(values.on)}".`)
  const picture = under(context, objects, named)
  if (!picture) {
    if (layout.picture !== named.layout.picture)
      throw invalidInput(
        `The objects belong to a picture that a step made, and "${String(values.on)}" does not have its pixels. Name that step, and set "on" to that name.`,
      )
    const same = (scale: 'scaleX' | 'scaleY') =>
      Math.abs(layout[scale]) === Math.abs(named.layout[scale])
    if (!same('scaleX') || !same('scaleY'))
      throw invalidInput(
        `"${String(values.on)}" has another size than the objects. Name the step that resizes, and set "on" to that name.`,
      )
    if (
      layout.scaleX !== named.layout.scaleX ||
      layout.scaleY !== named.layout.scaleY ||
      layout.swapped !== named.layout.swapped
    )
      throw invalidInput(
        `"${String(values.on)}" is turned in another way than the objects. Set "on" to the name of the step that uses flip or rotate.`,
      )
    if (
      !Number.isInteger(layout.x - named.layout.x) ||
      !Number.isInteger(layout.y - named.layout.y)
    )
      throw invalidInput(
        `The pixels of "${String(values.on)}" lie between those of the objects. Set "on" to the name of the step that uses match.`,
      )
    throw invalidInput('Draw on an image that covers every object.')
  }
  const { width, height, place } = image
  const { width: wanted = 1, color = '#00ff00', fill = 0 } = values
  const packed = Number.parseInt(String(color).slice(1), 16)
  const redPart = packed >> 16
  const greenPart = (packed >> 8) & 255
  const bluePart = packed & 255
  const inside = Number(fill)
  // The width counts full-resolution pixels. A line is at least one sample wide.
  const factor = Math.sqrt(layout.factorX * layout.factorY)
  const line = Math.max(1, Math.round(Number(wanted) / factor))
  const channels = shownChannels(picture)
  const paint = painter(picture)
  const [green, blue] = channels === 1 ? [0, 0] : [1, 2]
  const drawn = ownImage(context, {
    key: `${stepKey(input, context, { width: wanted, color, fill })} on ${picture.image.key}`,
    width,
    height,
    place,
    channels: 3,
    type: 'uint8',
    kind: 'color',
    keep: false,
    inputs: [image, picture.image],
    values: [rangeOf(context, picture)],
    scratch: 8,
    needs: (area, input) => (input ? area : around(image, area, line)),
    compute(area, [marked, below], [range]) {
      if (!marked || !below) throw invalidInput('outline needs objects and a picture')
      const shown = paint(below, given(range, Float64Array))
      const edges = findEdges(marked, area, line)
      const data = new arrays.uint8(area.width * area.height * 3)
      for (let row = 0, i = 0, from = 0, to = 0; row < area.height; row++) {
        let at = (area.y - marked.y + row) * marked.stride + area.x - marked.x
        for (let x = 0; x < area.width; x++, at++, i++, from += channels, to += 3) {
          // The share of the color: all of it on an edge, and `fill` inside.
          const share = edges[i] ? 1 : marked.data[at] ? inside : 0
          const rest = 1 - share
          data[to] = Math.round((shown[from] ?? 0) * rest + redPart * share)
          data[to + 1] = Math.round((shown[from + green] ?? 0) * rest + greenPart * share)
          data[to + 2] = Math.round((shown[from + blue] ?? 0) * rest + bluePart * share)
        }
      }
      return { ...area, channels: 3, stride: area.width * 3, data }
    },
  })
  const { objects: _objects, smaller: _smaller, ...rest } = input
  return {
    ...rest,
    image: drawn,
    components: (['red', 'green', 'blue'] as const).map((kind) => ({
      id: kind,
      kind,
      missing: [],
    })),
    ranges: [byteRange, byteRange, byteRange],
  }
}
