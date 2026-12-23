import { blankTile } from '../../engine/tile.ts'
import type { Samples, SampleType, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { shared } from '../shared/align.ts'
import { digitsNote } from '../shared/measured.ts'
import { type Markers, readWindow, scratch } from '../shared/window.ts'
import {
  type Context,
  kindNames,
  type NumberSamples,
  ownImage,
  type Step,
  stepKey,
  withoutObjects,
} from '../step.ts'

/** Copy samples of one type. */
function copy({ data, stride, channels, width, height }: Tile, output: Samples) {
  const row = width * channels
  for (let y = 0; y < height; y++) {
    const from = y * stride
    const part = data.subarray(from, from + row)
    if (output instanceof BigInt64Array && part instanceof BigInt64Array) output.set(part, y * row)
    else if (output instanceof BigUint64Array && part instanceof BigUint64Array)
      output.set(part, y * row)
    else if (
      !(output instanceof BigInt64Array || output instanceof BigUint64Array) &&
      !(part instanceof BigInt64Array || part instanceof BigUint64Array)
    )
      output.set(part, y * row)
  }
}

/** Write `value` to one component of every pixel that is not marked. */
function clear(
  marked: Float64Array,
  output: NumberSamples,
  channel: number,
  channels: number,
  value: number,
) {
  for (let i = 0, at = channel; i < marked.length; i++, at += channels) {
    const sample = marked[i] ?? 0
    if (sample === 0 || Number.isNaN(sample)) output[at] = value
  }
}
function clearWide(
  marked: Float64Array,
  output: BigInt64Array | BigUint64Array,
  channel: number,
  channels: number,
  value: bigint,
) {
  for (let i = 0, at = channel; i < marked.length; i++, at += channels) {
    const sample = marked[i] ?? 0
    if (sample === 0 || Number.isNaN(sample)) output[at] = value
  }
}

const float = /^float/u
const small = /^u?int(?:8|16)$/u

export function connect(whole: Step, values: OperationJsonObject, context: Context): Step {
  const other = context.others?.get('with')
  if (!other) throw invalidInput('Set "with" to a mask.')
  const [input, area] = shared(context, whole, other, 'with')
  const { kind } = area.image
  if ((kind !== 'mask' && kind !== 'labels') || area.components.length !== 1)
    throw invalidInput(
      `"with" needs a mask or numbered objects, and that image holds ${kindNames[kind]}. Use threshold first.`,
    )
  const { image, components } = input
  const drawn = image.kind === 'mask' || image.kind === 'labels'
  // The number that says "missing" in each component, in the type of the samples.
  const markers = components.map(({ missing }) => (drawn ? 0 : missing[0]))
  const same = float.test(image.type) || markers.every((marker) => marker !== undefined)
  const type: SampleType = same ? image.type : small.test(image.type) ? 'float32' : 'float64'
  const channels = components.length
  const reading = { channel: 0, missing: area.components[0]?.missing ?? [] }
  const marks = scratch()
  const buffer = scratch()

  return {
    ...withoutObjects(input),
    image: ownImage(context, {
      key: stepKey(whole, context, values),
      width: image.width,
      height: image.height,
      place: image.place,
      channels,
      type,
      kind: image.kind,
      ...(same && image.missing ? { missing: image.missing } : {}),
      keep: false,
      scratch: same ? 8 : 16,
      inputs: [image, area.image],
      values: [],
      needs: (part) => part,
      compute(part, [tile, mask]) {
        if (!tile || !mask) throw invalidInput('mask needs two images')
        const { samples: marked } = readWindow(mask, part, reading, 0, 0, marks)
        const output = blankTile({ channels, type }, part)
        const { data } = output
        if (same) copy(tile, data)
        for (let c = 0; c < channels; c++) {
          if (data instanceof BigInt64Array || data instanceof BigUint64Array) {
            clearWide(marked, data, c, channels, BigInt(markers[c] ?? 0))
            continue
          }
          if (!same) {
            const missing: Markers = components[c]?.missing ?? []
            const { samples } = readWindow(tile, part, { channel: c, missing }, 0, 0, buffer)
            for (let i = 0, at = c; i < samples.length; i++, at += channels)
              data[at] = samples[i] ?? 0
          }
          const value = same && !(float.test(type) && !drawn) ? Number(markers[c]) : Number.NaN
          clear(marked, data, c, channels, value)
        }
        return output
      },
    }),
    ...(same ? {} : { components: components.map((item) => ({ ...item, missing: [] })) }),
    notes: [...input.notes, ...(same ? [] : digitsNote(image, context))],
  }
}
