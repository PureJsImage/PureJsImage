import type { AbortOptions } from '../../../abort.ts'
import type { ImageDecoder } from '../../../codec.ts'
import { linearToSrgb, nclxToLinear } from '../../../codecs/icc.ts'
import { ImageError } from '../../../errors.ts'

// An even step can sample only one phase of alternating rows or columns.
export function meterStep(size: number) {
  const step = Math.floor(size / 128)
  return step % 2 === 0 ? step + 1 : step
}

// Small previews can guide exposure even when the requested picture needs more detail.
// Compare the layout first. An unrelated thumbnail must not set the exposure.
async function meter(width: number, height: number, blocks: ReturnType<ImageDecoder['decode']>) {
  const sums = new Float64Array(64),
    counts = new Uint32Array(64)
  const stepX = meterStep(width),
    stepY = meterStep(height)
  for await (const block of blocks) {
    try {
      for (let y = 0; y < block.height; y++) {
        const row = block.y + y
        if (row % stepY) continue
        const base = 8 * Math.floor((row * 8) / height)
        for (let x = 0; x < width; x += stepX) {
          const k = y * block.stride + 3 * x
          const cell = base + Math.floor((x * 8) / width)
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
  for (let i = 0; i < 64; i++) sums[i] = (sums[i] ?? 0) / (counts[i] || 1)
  return sums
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
  const target = mean(preview),
    source = mean(sensor)
  let xx = 0,
    xy = 0,
    yy = 0
  for (let i = 0; i < 64; i++) {
    const x = (sensor[i] ?? 0) - source,
      y = (preview[i] ?? 0) - target
    xx += x * x
    yy += y * y
    xy += x * y
  }
  if (xx < 0.01 || yy < 0.01 || xy < 0.75 * Math.sqrt(xx * yy)) return 1
  // Fit one gain in linear light. Bound the change to three stops.
  let low = 1 / 8,
    high = 8
  for (let step = 0; step < 12; step++) {
    const mid = (low + high) / 2
    let sum = 0
    for (const v of sensor) sum += linearToSrgb(Math.min(1, nclxToLinear(13, v) * mid))
    if (sum / 64 < target) low = mid
    else high = mid
  }
  return (low + high) / 2
}
