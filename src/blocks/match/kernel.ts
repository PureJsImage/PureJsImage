import { blankTile } from '../../engine/tile.ts'
import type { Area, EngineImage, Place, Samples, SampleType, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { facing } from '../shared/align.ts'
import { digitsNote } from '../shared/measured.ts'
import { hasPosition, samePicture } from '../shared/place.ts'
import { type Markers, readWindow, scratch } from '../shared/window.ts'
import { type Context, type Layout, ownImage, type Step, withoutObjects } from '../step.ts'

/** Where the new pixels lie along one axis, in pixels of the input. */
interface Line {
  /** Outer edge of the first new pixel. */
  readonly start: number
  /** Input pixels from one new pixel to the next. Negative when the direction changes. */
  readonly step: number
  /** Input pixels. */
  readonly length: number
}

const near = (value: number, slack: number) => {
  const whole = Math.round(value)
  return Math.abs(value - whole) < slack ? whole : value
}

/** The middle of a new pixel. Files round their positions, so a middle that is nearly met is met. */
const middle = ({ start, step }: Line, i: number) => near((start + (i + 0.5) * step) * 2, 1e-6) / 2

/** The input pixel under the middle of a new pixel, or -1. */
function under(line: Line, i: number) {
  const at = Math.floor(middle(line, i))
  return at >= 0 && at < line.length ? at : -1
}

/** Input pixels that new pixels need, always at least one. */
function reach(line: Line, first: number, count: number, radius: number) {
  const ends = [middle(line, first), middle(line, first + count - 1)]
  const last = line.length - 1
  const from = Math.min(last, Math.max(0, Math.floor(Math.min(...ends) - radius)))
  const to = Math.min(last, Math.max(0, Math.floor(Math.max(...ends) + radius)))
  return { from, count: to - from + 1 }
}

/** Input pixels and weights for some new pixels. */
interface Weights {
  readonly under: Int32Array
  readonly first: Int32Array
  readonly count: Int32Array
  /** `most` numbers for each new pixel. */
  readonly values: Float64Array
  readonly most: number
}

/** The nearest two input pixels, or a wider triangle when the new pixels are larger. */
function weigh(line: Line, from: number, count: number): Weights {
  const radius = Math.max(1, Math.abs(line.step))
  const most = Math.ceil(2 * radius) + 1
  const made: Weights = {
    under: new Int32Array(count),
    first: new Int32Array(count),
    count: new Int32Array(count),
    values: new Float64Array(count * most),
    most,
  }
  for (let i = 0; i < count; i++) {
    const at = middle(line, from + i) - 0.5
    made.under[i] = under(line, from + i)
    const first = Math.max(0, Math.floor(at - radius) + 1)
    const last = Math.min(line.length - 1, Math.ceil(at + radius) - 1)
    made.first[i] = first
    made.count[i] = Math.max(0, last - first + 1)
    for (let j = first; j <= last; j++)
      made.values[i * most + j - first] = 1 - Math.abs(j - at) / radius
  }
  return made
}

/** Copy the nearest pixel. Pixels outside the image stay 0. */
function copyNearest(
  { data, stride, channels, x: left, y: top }: Tile,
  { x, y, width, height }: Area,
  across: Line,
  down: Line,
  output: Samples,
) {
  const columns = Int32Array.from({ length: width }, (_, i) => under(across, x + i))
  for (let row = 0, to = 0; row < height; row++) {
    const line = under(down, y + row)
    if (line < 0) {
      to += width * channels
      continue
    }
    const start = (line - top) * stride - left * channels
    for (let i = 0; i < width; i++) {
      const column = columns[i] ?? -1
      if (column < 0) to += channels
      else
        for (let from = start + column * channels, c = 0; c < channels; c++)
          output[to++] = data[from + c] ?? 0
    }
  }
}

type Buffer = ReturnType<typeof scratch>

/**
 * Weighted means of the samples that are present, along rows and then along columns. The rows that
 * the next output row needs again are kept.
 */
function interpolate(
  samples: Float64Array,
  tile: Area,
  { width, height }: Area,
  across: Weights,
  down: Weights,
  channel: number,
  channels: number,
  output: Float32Array | Float64Array,
  buffer: Buffer,
) {
  const kept = down.most
  const all = buffer(2 * kept * width)
  const sums = all.subarray(0, kept * width)
  const weights = all.subarray(kept * width)
  const held = new Int32Array(kept).fill(-1)
  for (let row = 0; row < height; row++) {
    const first = down.first[row] ?? 0
    const count = down.count[row] ?? 0
    for (let line = first; line < first + count; line++) {
      const slot = line % kept
      if (held[slot] === line) continue
      held[slot] = line
      const from = (line - tile.y) * tile.width - tile.x
      for (let i = 0, at = slot * width; i < width; i++, at++) {
        const start = from + (across.first[i] ?? 0)
        const total = across.count[i] ?? 0
        let sum = 0
        let weight = 0
        for (let k = 0, w = i * across.most; k < total; k++, w++) {
          const sample = samples[start + k] ?? 0
          if (Number.isNaN(sample)) continue
          const share = across.values[w] ?? 0
          sum += share * sample
          weight += share
        }
        sums[at] = sum
        weights[at] = weight
      }
    }
    const under = down.under[row] ?? -1
    const centre = (under - tile.y) * tile.width - tile.x
    for (let i = 0, to = row * width * channels + channel; i < width; i++, to += channels) {
      const column = across.under[i] ?? -1
      if (under < 0 || column < 0 || Number.isNaN(samples[centre + column])) {
        output[to] = Number.NaN
        continue
      }
      let sum = 0
      let weight = 0
      for (let k = 0, w = row * down.most; k < count; k++, w++) {
        const at = ((first + k) % kept) * width + i
        const share = down.values[w] ?? 0
        sum += share * (sums[at] ?? 0)
        weight += share * (weights[at] ?? 0)
      }
      output[to] = sum / weight
    }
  }
}

function lineOf(from: number, step: number, length: number, start: number, wanted: number): Line {
  return { start: (start - from) / step, step: near(wanted / step, 1e-9), length }
}

/** Why one image cannot be put on the grid of the other. */
function checkPlaces(input: EngineImage, other: EngineImage) {
  const a = input.place
  const b = other.place
  if (a.space === b.space || samePicture(a, b)) return
  if (hasPosition(a) && hasPosition(b))
    throw invalidInput(
      `The two images use different coordinate systems or units: ${a.space} and ${b.space}. match needs the same one.`,
    )
  if (input.width !== other.width || input.height !== other.height)
    throw invalidInput(
      `${hasPosition(a) || hasPosition(b) ? 'Only one of the two images has a position' : 'The two images have no position'}, and their sizes differ: ${input.width} x ${input.height} and ${other.width} x ${other.height}. Nothing says how they lie on each other.`,
    )
}

const small = /^(?:u?int(?:8|16)|float32)$/u

export function connect(whole: Step, _values: OperationJsonObject, context: Context): Step {
  const other = context.others?.get('with')
  if (!other) throw invalidInput('Set "with" to an image.')
  const input = facing(context, other, whole)
  const { image, components, layout } = input
  checkPlaces(image, other.image)
  const target = other.image
  const { width, height, place } = target
  // The rows and the map of "with" replace those of the input.
  const { map: _map, southFirst: _southFirst, ...unplaced } = input
  const { map, southFirst } = other
  const grid = { ...(map ? { map } : {}), ...(southFirst ? { southFirst } : {}) }
  const onlyPosition = image.place.space !== place.space && !samePicture(image.place, place)
  if (onlyPosition)
    return {
      ...unplaced,
      ...grid,
      image: { ...image, key: `${image.key} at ${JSON.stringify(place)}`, place },
      layout: { ...layout, axes: other.layout.axes },
    }
  const from: Place = image.place
  const across = lineOf(from.x, from.stepX, image.width, place.x, place.stepX)
  const down = lineOf(from.y, from.stepY, image.height, place.y, place.stepY)
  const nearest = image.kind === 'mask' || image.kind === 'labels'
  const type: SampleType = nearest ? image.type : small.test(image.type) ? 'float32' : 'float64'
  const radius = (line: Line) => (nearest ? 0 : Math.max(1, Math.abs(line.step)) + 0.5)
  const channels = components.length
  const buffer = scratch()
  const work = scratch()
  const turned = across.step < 0 || down.step < 0

  const made = ownImage(context, {
    key: `${image.key}/match${JSON.stringify([width, height, place])}`,
    width,
    height,
    place,
    channels,
    type,
    kind: image.kind,
    ...(nearest && image.missing ? { missing: image.missing } : {}),
    keep: !nearest,
    scratch: nearest ? 0 : 24,
    inputs: [image],
    values: [],
    needs({ x, y, width, height }) {
      const columns = reach(across, x, width, radius(across))
      const rows = reach(down, y, height, radius(down))
      return { x: columns.from, y: rows.from, width: columns.count, height: rows.count }
    },
    compute(area, [tile]) {
      if (!tile) throw invalidInput('match needs an image')
      const output = blankTile({ channels, type }, area)
      const { data } = output
      if (nearest) copyNearest(tile, area, across, down, data)
      else if (data instanceof Float32Array || data instanceof Float64Array) {
        const columns = weigh(across, area.x, area.width)
        const rows = weigh(down, area.y, area.height)
        for (let c = 0; c < channels; c++) {
          const missing: Markers = components[c]?.missing ?? []
          const { samples } = readWindow(tile, tile, { channel: c, missing }, 0, 0, buffer)
          interpolate(samples, tile, area, columns, rows, c, channels, data, work)
        }
      }
      return output
    },
  })
  return {
    ...withoutObjects(unplaced),
    ...grid,
    image: made,
    ...(nearest ? {} : { components: components.map((item) => ({ ...item, missing: [] })) }),
    layout: turned ? other.layout : placed(layout, across, down, other.layout),
    notes: [
      ...input.notes,
      ...(nearest ? [] : digitsNote(image, context)),
      ...(turned
        ? [
            `Step ${context.step} (${context.block}) changed the direction of the rows or columns. Positions now count pixels of "with".`,
          ]
        : []),
    ],
  }
}

/** Positions still count the pixels of the input. */
function placed(from: Layout, across: Line, down: Line, { axes }: Layout): Layout {
  return {
    ...from,
    x: near((from.x + across.start) / across.step, 1e-6),
    y: near((from.y + down.start) / down.step, 1e-6),
    scaleX: from.scaleX * across.step,
    scaleY: from.scaleY * down.step,
    factorX: near(from.factorX * across.step, 1e-6),
    factorY: near(from.factorY * down.step, 1e-6),
    axes,
  }
}
