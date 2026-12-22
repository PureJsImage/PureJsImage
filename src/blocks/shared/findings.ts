import type { Area, EngineImage, EngineValue, Tile } from '../../engine/types.ts'
import {
  type Advice,
  type Context,
  cut,
  derived,
  given,
  type Layout,
  ownValue,
  pixelArea,
  type Step,
} from '../step.ts'
import { Table } from '../table.ts'
import { Runs } from './runs.ts'
import { readWindow, scratch } from './window.ts'
import { count, percent, short } from './words.ts'

/** What was found while a result was made: the end of a line in the report, and advice. */
export class Finding {
  readonly text: string
  readonly advice: readonly Advice[]
  constructor(text: string, advice: readonly Advice[] = []) {
    this.text = text
    this.advice = advice
  }
}

// The limits of all advice are guesses. They must be tested on new images.
const small = 10

const upper = (text: string) => `${text[0]?.toUpperCase()}${text.slice(1)}`

/** What some values read, by the keys of images and values. */
export function readBy(values: readonly Pick<EngineValue, 'key' | 'needs' | 'image'>[]) {
  const seen = new Set<string>()
  const areas = new Map<string, Area>()
  function visit({ key, needs, image }: (typeof values)[number]) {
    if (seen.has(key)) return
    seen.add(key)
    needs.forEach(visit)
    if (image) follow(image, { x: 0, y: 0, width: image.width, height: image.height })
  }
  function follow(image: EngineImage, area: Area) {
    const known = areas.get(image.key)
    const x = Math.min(known?.x ?? area.x, area.x)
    const y = Math.min(known?.y ?? area.y, area.y)
    const right = Math.max(known ? known.x + known.width : 0, area.x + area.width)
    const bottom = Math.max(known ? known.y + known.height : 0, area.y + area.height)
    const next = { x, y, width: right - x, height: bottom - y }
    if (known && next.width === known.width && next.height === known.height) return
    areas.set(image.key, next)
    image.values.forEach(visit)
    image.inputs.forEach((input, i) => {
      follow(input, image.needs(next, i))
    })
  }
  values.forEach(visit)
  return {
    /** The rectangle that covers all of it, or nothing when the image is not read. */
    area: ({ key }: EngineImage) => areas.get(key),
    makes: ({ key }: EngineValue) => seen.has(key),
  }
}

export type Reads = ReturnType<typeof readBy>

export const isWhole = ({ width, height }: EngineImage, part: Area) =>
  part.width === width && part.height === height

/** The rectangle of a step that a result reads. */
function partOf(context: Context, step: Step, part: Area) {
  const { x, y, width, height } = part
  return cut(context, step, `${step.image.key}/read ${x} ${y} ${width} ${height}`, part)
}

/** The share of marked pixels. `shown` is true when a result shows a part of the image only. */
export function markedShare(
  context: Context,
  mask: Step,
  part: Area,
  shown: boolean,
): EngineValue<Finding> {
  const { image } = partOf(context, mask, part)
  const where = shown && !isWhole(mask.image, part) ? ' in the part that is shown' : ''
  const { channels } = image
  return ownValue(context, {
    key: `${image.key}:marked${where}`,
    name: 'marked share',
    needs: [],
    image,
    block: 256,
    bytes: 0,
    begin() {
      let marked = 0
      return {
        add({ width, height, stride, data }) {
          for (let y = 0; y < height; y++)
            for (let x = 0, i = y * stride; x < width; x++, i += channels) if (data[i]) marked++
        },
        finish: () => marks(marked, image.width * image.height, where),
      }
    },
  })
}

function marks(marked: number, all: number, where: string): Finding {
  const share = marked / all
  const advice: Advice[] = []
  if (!marked)
    advice.push({ kind: 'empty', text: 'Nothing is marked. Look at the values with statistics.' })
  else if (share < 0.0001 || share > 0.9)
    advice.push({
      kind: 'marked',
      text: `${upper(percent(share))} of the pixels are marked${where}. Check the value and the side that is marked.`,
    })
  return new Finding(`${percent(share)} marked${where}`, advice)
}

/** Which values are drawn as black and white, and how many of those that a result reads lie outside. */
export const clippedShare =
  (context: Context, name: string, step: Step, range: EngineValue<Float64Array>) =>
  (reads: Reads): EngineValue<Finding> | undefined => {
    const part = reads.area(step.image)
    if (!part) return
    const { image, components } = partOf(context, step, part)
    const reading = { channel: 0, missing: components[0]?.missing ?? [] }
    const buffer = scratch()
    return ownValue(context, {
      key: `${image.key}:clipped ${range.key}`,
      name: 'clipped share',
      needs: [range],
      image,
      block: 256,
      bytes: 0,
      begin([made]) {
        const [black = 0, white = 0] = given(made, Float64Array)
        let present = 0
        let clipped = 0
        return {
          add(tile) {
            const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
            for (let i = 0; i < samples.length; i++) {
              const value = samples[i] ?? 0
              if (Number.isNaN(value)) continue
              present++
              if (value < black || value > white) clipped++
            }
          },
          finish: () =>
            new Finding(
              `${name} shows ${short(black)} to ${short(white)} and clips ${percent(clipped, present || 1)}`,
            ),
        }
      },
    })
  }

/** How many objects there are and how large. */
export const objectSizes = (
  context: Context,
  layout: Layout,
  runs: EngineValue,
): EngineValue<Finding> =>
  derived(context, `${runs.key}:sizes`, [runs], ([made], grow) => {
    const found = given(made, Runs)
    grow(9 * found.count)
    return sizes(found, pixelArea(layout))
  })

function sizes({ width, height, first, from, to, object, count: total }: Runs, pixel: number) {
  if (!total)
    return new Finding('none found', [
      { kind: 'empty', text: 'Nothing was found. Look at the threshold with look().' },
    ])
  const areas = new Float64Array(total)
  const touches = new Uint8Array(total)
  let marked = 0
  for (let row = 0; row < height; row++)
    for (let run = first[row] ?? 0; run < (first[row + 1] ?? 0); run++) {
      const i = (object[run] ?? 0) - 1
      const start = from[run] ?? 0
      const end = to[run] ?? 0
      areas[i] = (areas[i] ?? 0) + end - start
      marked += end - start
      if (!row || row === height - 1 || !start || end === width) touches[i] = 1
    }
  areas.sort()
  const largest = (areas[total - 1] ?? 0) / marked
  const median = pixel * (((areas[(total - 1) >> 1] ?? 0) + (areas[total >> 1] ?? 0)) / 2)
  let tiny = 0
  while (tiny < total && (areas[tiny] ?? 0) * pixel < small) tiny++
  const edge = touches.reduce((sum, one) => sum + one, 0)
  const advice: Advice[] = []
  if (tiny > total / 2)
    advice.push({
      kind: 'small',
      text: `${upper(percent(tiny / total))} of the objects are under ${small} px. This is usually noise. Blur first, or use keep.`,
    })
  if (total > 1 && largest > 0.4)
    advice.push({
      kind: 'large',
      text: `One object holds ${percent(largest)} of the marked area. It may be background or several touching objects.`,
    })
  const size = `${count(Math.round(median))} px`
  const text =
    total === 1
      ? `1 found with ${size}.`
      : `${count(total)} found. Median ${size}. The largest holds ${percent(largest)} of the marked area.`
  return new Finding(
    edge ? `${text} ${count(edge)} ${edge === 1 ? 'touches' : 'touch'} the edge.` : text,
    advice,
  )
}

const named: Readonly<Record<string, string>> = {
  minimum: 'minimum',
  maximum: 'maximum',
  mean: 'mean',
  populationStandardDeviation: 'deviation',
  largest: 'largest',
  similarity: 'similarity',
  matched: 'matched',
  missed: 'missed',
  extra: 'extra',
  f1: 'F1',
}

/** The first row of a table that describes the whole image, such as the one of statistics. */
export const rowNumbers = (context: Context, table: EngineValue<Table>): EngineValue<Finding> =>
  derived(context, `${table.key}:numbers`, [table], ([made]) => {
    const text = given(made, Table).columns.flatMap(({ name, values, unit }) => {
      const value = values[0] ?? Number.NaN
      if (name === 'different') return [`${percent(value)} of the pixels differ`]
      return named[name] ? [`${named[name]} ${short(value)}${unit ? ` ${unit}` : ''}`] : []
    })
    return new Finding(text.join(', '))
  })

const largestSample: Readonly<Record<string, number>> = {
  uint8: 2 ** 8 - 1,
  uint16: 2 ** 16 - 1,
  int8: 2 ** 7 - 1,
  int16: 2 ** 15 - 1,
}

/** Missing and clipped samples in the part of the input that a result reads. */
export function sampleQuality(
  context: Context,
  input: Step,
  part: Area,
): EngineValue<Finding> | undefined {
  const { image, components, ranges } = partOf(context, input, part)
  const { type, kind } = image
  if (kind === 'mask' || kind === 'labels') return
  const shown = components.filter((component) => component.kind !== 'alpha')
  const states = shown.map(({ missing }, channel) => ({
    channel,
    missing,
    white: largestSample[type] ? (ranges?.[channel]?.[1] ?? largestSample[type] ?? 0) : 0,
    top: 0,
    between: 0,
    holes: 0,
  }))
  type State = (typeof states)[number]
  // Whole numbers without a marker are never missing.
  const plain = /^u?int(?:8|16)$/u.test(type)
  const buffer = scratch()
  function direct(state: State, { width, height, stride, channels, data }: Tile) {
    const { channel, white } = state
    let top = 0
    let between = 0
    for (let y = 0; y < height; y++)
      for (let x = 0, i = y * stride + channel; x < width; x++, i += channels) {
        const value = Number(data[i])
        if (value >= white) top++
        else if (value > 0) between++
      }
    state.top += top
    state.between += between
  }
  function careful(state: State, tile: Tile) {
    const { white } = state
    const { samples } = readWindow(tile, tile, state, 0, 0, buffer)
    for (let i = 0; i < samples.length; i++) {
      const value = samples[i] ?? 0
      if (Number.isNaN(value)) state.holes++
      else if (white && value >= white) state.top++
      else if (value > 0) state.between++
    }
  }
  return ownValue(context, {
    key: `${image.key}:samples`,
    name: 'missing and clipped samples',
    needs: [],
    image,
    block: 256,
    bytes: 0,
    begin: () => ({
      add(tile) {
        for (const state of states)
          if (plain && !state.missing.length) direct(state, tile)
          else careful(state, tile)
      },
      finish: () => lost(states, image.width * image.height),
    }),
  })
}

function lost(
  states: readonly {
    readonly white: number
    readonly top: number
    readonly between: number
    readonly holes: number
  }[],
  all: number,
): Finding {
  const advice: Advice[] = []
  const holes = Math.max(...states.map((state) => state.holes)) / all
  if (holes > 0.5)
    advice.push({
      kind: 'missing',
      text: `${upper(percent(holes))} of the samples are missing. Choose a region that has values.`,
    })
  // A picture of two values, such as a stored mask, is not clipped.
  const clipped = states
    .filter(({ white, between }) => white && between > 0.05 * all)
    .sort((a, b) => b.top - a.top)[0]
  if (clipped && clipped.top > 0.01 * all)
    advice.push({
      kind: 'clipped',
      text: `${upper(percent(clipped.top / all))} of the samples have the largest value that the file can hold, ${count(clipped.white)}. Differences above it are lost.`,
    })
  return new Finding(holes ? `${upper(percent(holes))} of the samples are missing.` : '', advice)
}
