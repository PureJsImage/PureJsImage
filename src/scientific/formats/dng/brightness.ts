import type { AbortOptions } from '../../../abort.ts'
import type { ImageDecoder } from '../../../codec.ts'
import { linearToSrgb, nclxToLinear } from '../../../codecs/icc.ts'
import { ImageError } from '../../../errors.ts'

// An even step can sample only one phase of alternating rows or columns.
export function meterStep(size: number) {
  const step = Math.floor(size / 128)
  return step % 2 === 0 ? step + 1 : step
}

const side = 16
const cells = side * side

// Small previews can guide exposure even when the requested picture needs more detail.
// Compare the layout first. An unrelated thumbnail must not set the exposure.
async function meter(width: number, height: number, blocks: ReturnType<ImageDecoder['decode']>) {
  const sums = new Float64Array(cells),
    counts = new Uint32Array(cells)
  const stepX = meterStep(width),
    stepY = meterStep(height)
  for await (const block of blocks) {
    try {
      for (let y = 0; y < block.height; y++) {
        const row = block.y + y
        if (row % stepY) continue
        const base = side * Math.floor((row * side) / height)
        for (let x = 0; x < width; x += stepX) {
          const k = y * block.stride + 3 * x
          const cell = base + Math.floor((x * side) / width)
          sums[cell] =
            (sums[cell] ?? 0) +
            ((block.data[k] ?? 0) + 2 * (block.data[k + 1] ?? 0) + (block.data[k + 2] ?? 0)) / 1020
          counts[cell] = (counts[cell] ?? 0) + 1
        }
      }
    } finally {
      block.release?.()
    }
  }
  for (let i = 0; i < cells; i++) sums[i] = (sums[i] ?? 0) / (counts[i] || 1)
  return sums
}

/** Position of each value from dark to light, from -0.5 to 0.5. Equal values share one position. */
function ranks(values: Float64Array) {
  const order = Array.from(values.keys()).sort((a, b) => (values[a] ?? 0) - (values[b] ?? 0))
  const result = new Float64Array(values.length)
  for (let from = 0, to = 0; from < order.length; from = to) {
    const value = values[order[from] ?? 0] ?? 0
    while (to < order.length && (values[order[to] ?? 0] ?? 0) - value < 0.002) to++
    const rank = (from + to) / 2 / order.length - 0.5
    for (let i = from; i < to; i++) result[order[i] ?? 0] = rank
  }
  return result
}

/**
 * Whether two pictures have the same light and dark areas. A camera changes the brightness and the
 * contrast of its preview, and the order of the areas from dark to light stays. In 23 files
 * the agreement was 0.91 or more. Between different photos it was 0.73 or less.
 * A preview that fails keeps the recorded exposure, so the limit is close to the real previews.
 */
function alike(a: Float64Array, b: Float64Array) {
  const [p, q] = [ranks(a), ranks(b)]
  let xx = 0,
    xy = 0,
    yy = 0
  for (let i = 0; i < p.length; i++) {
    const x = p[i] ?? 0,
      y = q[i] ?? 0
    xx += x * x
    yy += y * y
    xy += x * y
  }
  return xy > 0.9 * Math.sqrt(xx * yy)
}

export async function exposure(
  open: () => Promise<ImageDecoder>,
  width: number,
  height: number,
  raw: ReturnType<ImageDecoder['decode']>,
  options: AbortOptions,
) {
  let preview: Float64Array
  try {
    const decoder = await open()
    if (decoder.pixelFormat !== 'rgb8') return 1
    preview = await meter(decoder.width, decoder.height, decoder.decode(options))
  } catch (error) {
    if (!(error instanceof ImageError) || options.signal?.aborted) throw error
    return 1
  }
  const sensor = await meter(width, height, raw)
  const mean = (v: Float64Array) => v.reduce((a, b) => a + b, 0) / v.length
  const target = mean(preview)
  if (!alike(preview, sensor)) return 1
  // Fit one gain in linear light. Bound the change to three stops.
  let low = 1 / 8,
    high = 8
  for (let step = 0; step < 12; step++) {
    const mid = (low + high) / 2
    let sum = 0
    for (const v of sensor) sum += linearToSrgb(Math.min(1, nclxToLinear(13, v) * mid))
    if (sum / cells < target) low = mid
    else high = mid
  }
  return (low + high) / 2
}
