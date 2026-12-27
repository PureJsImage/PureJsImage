import { arrays, blankTile, is64Bit } from '../../engine/tile.ts'
import type { EngineValue, ImageKind, Samples, SampleType, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { remainder } from '../../sample-sum.ts'
import { integerMean } from '../shared/integer-mean.ts'
import { digitsNote } from '../shared/measured.ts'
import { type Markers, readWindow, scratch } from '../shared/window.ts'
import {
  type Context,
  derived,
  given,
  isWide,
  type NumberSamples,
  ownImage,
  ownValue,
  type Step,
  stepKey,
  withoutObjects,
} from '../step.ts'

/** What the planes so far gave, for every sample of the image. */
class Sums {
  readonly values: Samples
  /** Samples that were present. Only a mean needs it. */
  readonly counts: Uint32Array
  /** Planes that each pixel has. Two results can add the same plane at the same time. */
  readonly planes: Uint32Array
  readonly high?: BigInt64Array
  readonly corrections: Float64Array | undefined
  constructor(values: Samples, counts: Uint32Array, planes: Uint32Array, compensate: boolean) {
    if (is64Bit(values) && counts.length) this.high = new BigInt64Array(values.length)
    this.corrections = compensate ? new Float64Array(values.length) : undefined
    this.values = values
    this.counts = counts
    this.planes = planes
  }
}

/** Where a tile goes in the whole image. */
interface Target {
  readonly across: number
  readonly channel: number
  readonly channels: number
}

/** Keep the larger or the smaller sample. `empty` stands for a pixel that was missing so far. */
function extreme(
  samples: Float64Array,
  { x, y, width, height }: Tile,
  values: NumberSamples,
  { across, channel, channels }: Target,
  empty: number,
  larger: boolean,
) {
  for (let row = 0, i = 0; row < height; row++)
    for (
      let column = 0, to = ((y + row) * across + x) * channels + channel;
      column < width;
      column++, i++, to += channels
    ) {
      const sample = samples[i] ?? 0
      if (Number.isNaN(sample)) continue
      const known = values[to] ?? 0
      if (known === empty || Number.isNaN(known) || (larger ? sample > known : sample < known))
        values[to] = sample
    }
}

/** Add the samples of a plane to the pixels that do not have it yet. */
function add(
  samples: Float64Array,
  { x, y, width, height }: Tile,
  { values, counts, planes, corrections }: Sums,
  { across, channel, channels }: Target,
  plane: number,
) {
  if (is64Bit(values)) throw invalidInput('The planes have different types.')
  const last = channel === channels - 1
  for (let row = 0, i = 0; row < height; row++)
    for (let column = 0, pixel = (y + row) * across + x; column < width; column++, i++, pixel++) {
      if ((planes[pixel] ?? 0) > plane) continue
      if (last) planes[pixel] = plane + 1
      const sample = samples[i] ?? 0
      if (Number.isNaN(sample)) continue
      const to = pixel * channels + channel
      const sum = values[to] ?? 0
      const next = sum + sample
      if (corrections) corrections[to] = (corrections[to] ?? 0) + remainder(sum, sample, next)
      values[to] = next
      counts[to] = (counts[to] ?? 0) + 1
    }
}

/** What a pixel holds before any sample was found. */
function startOf(type: SampleType, markers: Markers, larger: boolean) {
  if (type === 'float32' || type === 'float64') return Number(markers[0] ?? Number.NaN)
  if (markers.length) return Number(markers[0])
  const bits = arrays[type].BYTES_PER_ELEMENT * 8
  const signed = type.startsWith('int')
  if (larger) return signed ? -(2 ** (bits - 1)) : 0
  return 2 ** (signed ? bits - 1 : bits) - 1
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const { planes, image, components } = input
  if (!planes)
    throw invalidInput(
      'project needs every plane of an axis. Open the file with "at": { "z": "all" }, with the name of the axis from inspect.',
    )
  const { axis, method } = values
  const [along, ...more] = planes.axes
  if (more.length)
    throw invalidInput(
      `project combines one axis. Open the file with "all" for only one of ${planes.axes.join(' and ')}.`,
    )
  if (axis !== undefined && axis !== along)
    throw invalidInput(
      `The file was opened with every position along "${along}", not "${String(axis)}".`,
    )
  if (method !== 'maximum' && method !== 'minimum' && method !== 'mean')
    throw invalidInput('Set "method" to maximum, minimum or mean.')
  const mean = method === 'mean'
  const compensate = mean && image.type.startsWith('float')
  const larger = method === 'maximum'
  const { width, height, place } = image
  const channels = components.length
  const wide = isWide(image.type)
  const type: SampleType = mean ? 'float64' : image.type
  const marked = !mean
  const key = `${stepKey(input, context, values)} along ${along}`
  const count = width * height * channels
  const buffer = scratch()
  const empty = components.map(({ missing }) => startOf(type, marked ? missing : [], larger))
  const start = derived(
    context,
    `${key} start`,
    [],
    () => {
      const values = new arrays[wide ? image.type : type](count)
      if (is64Bit(values) && !mean) {
        const limit = values instanceof BigUint64Array ? 1n << 64n : 1n << 63n
        const first = larger ? (values instanceof BigUint64Array ? 0n : -limit) : limit - 1n
        for (let i = 0; i < count; i++)
          values[i] = BigInt(components[i % channels]?.missing[0] ?? first)
      } else if (!mean)
        for (let i = 0; i < count; i += channels)
          for (let c = 0; c < channels; c++) values[i + c] = empty[c] ?? 0
      return new Sums(
        values,
        new Uint32Array(mean ? count : 0),
        new Uint32Array(mean ? width * height : 0),
        compensate,
      )
    },
    count * (arrays[type].BYTES_PER_ELEMENT + (compensate || (wide && mean) ? 8 : 0)) +
      (mean ? 4 * (count + width * height) : 0),
  )

  const pass = ({ image, components }: Step, plane: number, before: readonly EngineValue[]) =>
    ownValue(context, {
      key: `${key} ${plane}`,
      needs: [start, ...before],
      image,
      block: 256,
      bytes: 0,
      begin([made]) {
        const sums = given(made, Sums)
        return {
          add(tile) {
            for (let c = 0; c < channels; c++) {
              const missing: Markers = components[c]?.missing ?? []
              if (is64Bit(sums.values)) {
                const { values, high, counts, planes } = sums
                const { data, stride } = tile
                if (!is64Bit(data)) throw invalidInput('The planes have different types.')
                const empty = components[c]?.missing[0]
                for (let y = 0; y < tile.height; y++)
                  for (let x = 0, j = y * stride + c; x < tile.width; x++, j += channels) {
                    const pixel = (tile.y + y) * width + tile.x + x
                    const i = pixel * channels + c
                    if (high) {
                      if ((planes[pixel] ?? 0) > plane) continue
                      if (c === channels - 1) planes[pixel] = plane + 1
                    }
                    const v = data[j] ?? 0n
                    if (missing.includes(v)) continue
                    const old = values[i] ?? 0n
                    if (high) {
                      const sum = BigInt.asUintN(64, old) + v
                      values[i] = sum
                      high[i] = (high[i] ?? 0n) + (sum >> 64n)
                      counts[i] = (counts[i] ?? 0) + 1
                    } else if (old === empty || (larger ? v > old : v < old)) values[i] = v
                  }
                continue
              }
              const { samples } = readWindow(tile, tile, { channel: c, missing }, 0, 0, buffer)
              const target = { across: width, channel: c, channels }
              if (mean) add(samples, tile, sums, target, plane)
              else extreme(samples, tile, sums.values, target, empty[c] ?? 0, larger)
            }
          },
          finish: () => sums,
        }
      },
    })
  // Each pass waits for the one before it, so only one plane is read at a time.
  let last: EngineValue<Sums> = start
  for (const [i, plane] of planes.steps.entries()) last = pass(plane, i, i ? [last] : [])

  const kind: ImageKind = mean && image.kind !== 'color' ? 'values' : image.kind
  const { planes: _planes, others, ranges, ...rest } = withoutObjects(input)
  return {
    ...rest,
    ...(others ? { others: others.filter(({ key }) => key !== along) } : {}),
    ...(ranges && kind === image.kind ? { ranges } : {}),
    image: ownImage(context, {
      key,
      width,
      height,
      place,
      channels,
      type,
      kind,
      ...(!mean && image.compact === 'filtered' ? { compact: image.compact } : {}),
      ...(marked && image.missing ? { missing: image.missing } : {}),
      keep: false,
      inputs: [],
      values: [start, last],
      needs: (area) => area,
      compute(area, _tiles, made) {
        const { values, counts, corrections, high } = given(made[1], Sums)
        const output = blankTile({ channels, type }, area)
        const { data } = output
        const row = area.width * channels
        for (let y = 0; y < area.height; y++) {
          const from = ((area.y + y) * width + area.x) * channels
          if (is64Bit(values)) {
            if (is64Bit(data)) data.set(values.subarray(from, from + row), y * row)
            else if (high)
              for (let i = 0; i < row; i++) {
                const at = from + i
                data[y * row + i] = integerMean(
                  ((high[at] ?? 0n) << 64n) + BigInt.asUintN(64, values[at] ?? 0n),
                  counts[at] ?? 0,
                  context.precision,
                )
              }
            continue
          }
          if (is64Bit(data)) throw invalidInput('The planes have different types.')
          if (!mean) data.set(values.subarray(from, from + row), y * row)
          else
            for (let i = 0; i < row; i++) {
              const present = counts[from + i] ?? 0
              data[y * row + i] = present
                ? ((values[from + i] ?? 0) + (corrections?.[from + i] ?? 0)) / present
                : Number.NaN
            }
        }
        return output
      },
    }),
    ...(marked ? {} : { components: components.map((item) => ({ ...item, missing: [] })) }),
    notes: [...input.notes, ...(mean ? digitsNote(image, context, false) : [])],
  }
}
