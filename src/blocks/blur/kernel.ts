import type { Area, SampleType, Tile } from '../../engine/types.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { digitsNote, measured } from '../shared/measured.ts'
import {
  absolute,
  difference,
  type Reading,
  readWindow,
  scratch,
  type Window,
} from '../shared/window.ts'
import {
  type Context,
  type Layout,
  type NumberSamples,
  oneComponent,
  pixelImage,
  type Step,
  stepKey,
} from '../step.ts'

/** Half of a Gaussian that reaches four sigma, from the middle outwards. All weights sum to 1. */
export function gaussian(sigma: number) {
  const radius = Math.floor(4 * sigma + 0.5)
  const weights = Float64Array.from({ length: radius + 1 }, (_, i) =>
    Math.exp((-0.5 * i * i) / (sigma * sigma)),
  )
  const sum = 2 * weights.reduce((total, weight) => total + weight, 0) - 1
  return weights.map((weight) => weight / sum)
}

type Buffer = ReturnType<typeof scratch>

/** Two weighted sums, along rows and then along columns. The order of additions never changes. */
function convolve(
  { width, height, stride, start }: Window,
  samples: Float64Array,
  across: Float64Array,
  down: Float64Array,
  middle: Float64Array,
  output: Float64Array,
) {
  const reachX = across.length - 1
  const reachY = down.length - 1
  const first = across[0] ?? 0
  const rows = height + 2 * reachY
  for (let row = 0, to = 0; row < rows; row++) {
    const from = start + (row - reachY) * stride
    for (let i = from; i < from + width; i++, to++) {
      let sum = first * (samples[i] ?? 0)
      for (let k = 1; k <= reachX; k++)
        sum += (across[k] ?? 0) * ((samples[i - k] ?? 0) + (samples[i + k] ?? 0))
      middle[to] = sum
    }
  }
  const centre = down[0] ?? 0
  for (let row = 0; row < height; row++) {
    const to = row * width
    const from = (row + reachY) * width
    for (let x = 0; x < width; x++) output[to + x] = centre * (middle[from + x] ?? 0)
    for (let k = 1; k <= reachY; k++) {
      const weight = down[k] ?? 0
      const above = from - k * width
      const below = from + k * width
      for (let x = 0; x < width; x++)
        output[to + x] =
          (output[to + x] ?? 0) + weight * ((middle[above + x] ?? 0) + (middle[below + x] ?? 0))
    }
  }
}

/** What `convolve` gives for ones, so that tiles without missing samples get the same digits. */
const weightOf = (weights: Float64Array, value: number) => {
  let sum = (weights[0] ?? 0) * value
  for (let k = 1; k < weights.length; k++) sum += (weights[k] ?? 0) * (value + value)
  return sum
}

/**
 * Smooth a window that holds the reach of both kernels on every side. Each result is the weighted
 * mean of the samples that are present. A missing sample stays missing.
 */
export function blur(
  window: Window,
  across: Float64Array,
  down: Float64Array,
  output: NumberSamples,
  buffer: Buffer,
) {
  const { width, height, samples, stride, start, holes } = window
  const area = width * height
  const middleSize = width * (height + 2 * (down.length - 1))
  const all = buffer(middleSize + 2 * area + (holes ? samples.length : 0))
  const middle = all.subarray(0, middleSize)
  const sums = all.subarray(middleSize, middleSize + area)
  if (!holes) {
    const weight = weightOf(down, weightOf(across, 1))
    convolve(window, samples, across, down, middle, sums)
    for (let i = 0; i < area; i++) output[i] = (sums[i] ?? 0) / weight
    return
  }
  const weights = all.subarray(middleSize + area, middleSize + 2 * area)
  const present = all.subarray(middleSize + 2 * area)
  for (let i = 0; i < samples.length; i++) {
    const missing = Number.isNaN(samples[i])
    present[i] = missing ? 0 : 1
    if (missing) samples[i] = 0
  }
  convolve(window, samples, across, down, middle, sums)
  convolve(window, present, across, down, middle, weights)
  for (let row = 0, i = 0; row < height; row++)
    for (let x = 0; x < width; x++, i++)
      output[i] = present[start + row * stride + x]
        ? (sums[i] ?? 0) / (weights[i] ?? 0)
        : Number.NaN
}

/**
 * Keep the horizontal sum as a difference from a nearby sample. For the vertical pass,
 * move each row to the output pixel's centre before combining the sums. Store indices
 * so the reference keeps all its bits even when the samples are 64-bit integers.
 */
function blur64(
  tile: Tile,
  area: Area,
  { channel, missing }: Reading,
  across: Float64Array,
  down: Float64Array,
  output: NumberSamples,
  buffer: Buffer,
) {
  const { data, channels, stride } = tile
  const { width, height } = area
  const size = width * tile.height
  const work = buffer(3 * size)
  const refs = work.subarray(0, size)
  const sums = work.subarray(size, 2 * size)
  const weights = work.subarray(2 * size)
  const present = (value: number | bigint) =>
    Number.isFinite(Number(value)) && !missing.includes(value)
  for (let y = 0, i = 0; y < tile.height; y++) {
    const start = y * stride + channel
    for (let x = 0; x < width; x++, i++) {
      const column = area.x - tile.x + x
      let ref = start + column * channels
      let base = data[ref] ?? 0
      let sum = 0
      let total = 0
      for (let dx = 1 - across.length; dx < across.length; dx++) {
        const at = start + Math.max(0, Math.min(tile.width - 1, column + dx)) * channels
        const value = data[at] ?? 0
        if (!present(value)) continue
        if (!total && !present(base)) {
          ref = at
          base = value
        }
        const weight = across[Math.abs(dx)] ?? 0
        sum += weight * difference(value, base)
        total += weight
      }
      refs[i] = ref
      sums[i] = sum
      weights[i] = total
    }
  }
  for (let y = 0, i = 0; y < height; y++) {
    const row = area.y - tile.y + y
    for (let x = 0; x < width; x++, i++) {
      const centre = data[row * stride + (area.x - tile.x + x) * channels + channel] ?? 0
      if (!present(centre)) {
        output[i] = Number.NaN
        continue
      }
      let sum = 0
      let total = 0
      for (let dy = 1 - down.length; dy < down.length; dy++) {
        const at = Math.max(0, Math.min(tile.height - 1, row + dy)) * width + x
        const rowWeight = weights[at] ?? 0
        if (!rowWeight) continue
        const weight = down[Math.abs(dy)] ?? 0
        const base = data[refs[at] ?? 0] ?? 0
        sum += weight * ((sums[at] ?? 0) + rowWeight * difference(base, centre))
        total += weight * rowWeight
      }
      output[i] = absolute(centre, sum / total)
    }
  }
}

const single = Float64Array.of(1)
const small = /^u?int(?:8|16)$/u

/**
 * The kernels along both axes. A window counts full-resolution pixels. Below half a sample of a
 * smaller level it does nothing.
 */
export const blurKernels = ({ factorX, factorY }: Layout, sigma: number) =>
  [factorX, factorY].map((factor) =>
    factor > 1 && sigma / factor < 0.5 ? single : gaussian(sigma / factor),
  )
export const skippedNote = ({ step, block }: Context, sigma: number) =>
  `Step ${step} (${block}) was skipped. Its sigma of ${sigma} is less than half a pixel of the level that was read.`

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const chosen = measured(input, values, context)
  const { image, component, range } = chosen
  const sigma = Number(values.sigma)
  const [across = single, down = single] = blurKernels(input.layout, sigma)
  const type: SampleType =
    small.test(image.type) || image.type === 'float32' ? 'float32' : 'float64'
  const read = scratch()
  const work = scratch()
  const made = pixelImage(
    context,
    image,
    {
      key: stepKey(input, context, values),
      type,
      kind: 'values',
      keep: true,
      reach: [across.length - 1, down.length - 1],
      scratch: 40,
    },
    (tile, area, output) =>
      image.type.endsWith('64')
        ? blur64(tile, area, chosen, across, down, output, work)
        : blur(
            readWindow(tile, area, chosen, across.length - 1, down.length - 1, read),
            across,
            down,
            output,
            work,
          ),
  )
  const skipped = across === single && down === single
  const notes = skipped ? [skippedNote(context, sigma)] : digitsNote(image, context)
  const { step: from } = chosen
  if (skipped && from.components.length === 1) return { ...from, notes: [...from.notes, ...notes] }
  const result = oneComponent(from, made, { ...component, missing: [] }, range)
  return { ...result, notes: [...result.notes, ...notes] }
}
