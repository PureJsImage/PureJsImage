import type { Area, EngineImage, EngineValue, Tile } from '../../engine/types.ts'
import { rec709Luma } from '../../luma.ts'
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
  /** The colors hold more than their gray shows. */
  readonly colorful: boolean
  constructor(text: string, advice: readonly Advice[] = [], colorful = false) {
    this.text = text
    this.advice = advice
    this.colorful = colorful
  }
}

// The limits of all advice were chosen on 60 programs and tested on 60 others. The results are in
// docs/architecture/image-programs-evidence.md. Test a change on programs that nobody used before.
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
    if (!area.width || !area.height) return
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

/**
 * The share of marked pixels. `shown` is true when a result shows a part of the image only. `most`
 * is the largest share without advice.
 */
export function markedShare(
  context: Context,
  mask: Step,
  part: Area,
  shown: boolean,
  most: number,
): EngineValue<Finding> {
  const { image } = partOf(context, mask, part)
  const where = shown && !isWhole(mask.image, part) ? ' in the part that is shown' : ''
  const { channels } = image
  return ownValue(context, {
    key: `${image.key}:marked${where} ${most}`,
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
        finish: () => marks(marked, image.width * image.height, where, most),
      }
    },
  })
}

function marks(marked: number, all: number, where: string, most: number): Finding {
  const share = marked / all
  const advice: Advice[] = []
  if (!marked)
    advice.push({ kind: 'empty', text: 'Nothing is marked. Look at the values with statistics.' })
  else if (share < 0.0001 || share > most)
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
        let missing = 0
        return {
          add(tile) {
            const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
            for (let i = 0; i < samples.length; i++) {
              const value = samples[i] ?? 0
              if (Number.isNaN(value)) {
                missing++
                continue
              }
              present++
              if (value < black || value > white) clipped++
            }
          },
          finish: () =>
            new Finding(
              `${name} shows ${short(black)} to ${short(white)} and clips ${percent(clipped, present || 1)}${missing ? `, with ${percent(missing, present + missing)} missing` : ''}`,
            ),
        }
      },
    })
  }

/** How many objects there are and how large. `apart` is true when touching objects were split. */
export const objectSizes = (
  context: Context,
  layout: Layout,
  runs: EngineValue,
  table: EngineValue<Table>,
  apart: boolean,
): EngineValue<Finding> =>
  derived(
    context,
    `${runs.key}:sizes${apart ? ' apart' : ''}`,
    [runs, table],
    ([made, rows], grow) => {
      const found = given(made, Runs)
      grow(9 * found.count)
      const pixel = pixelArea(layout)
      return sizes(found, pixel, apart ? 0 : lumps(given(rows, Table), pixel))
    },
  )

/**
 * The share of the marked area in objects that are large and not round or oval. A dent makes an
 * object smaller than the ellipse with the same second moments, as two touching objects have it.
 */
function lumps(table: Table, pixel: number) {
  const { rowCount } = table
  if (rowCount < 10) return 0
  const [areas, major, minor] = ['area', 'majorAxisLength', 'minorAxisLength'].map(
    (name) => table.column(name).values,
  )
  if (!areas || !major || !minor) return 0
  const middle = Float64Array.from(areas).sort()[rowCount >> 1] ?? 0
  // A pixel has an extent of its own, which counts in small objects.
  const own = (4 / 3) * pixel
  let all = 0
  let dented = 0
  for (let i = 0; i < rowCount; i++) {
    const area = areas[i] ?? 0
    const oval =
      (Math.PI / 4) * Math.sqrt(((major[i] ?? 0) ** 2 + own) * ((minor[i] ?? 0) ** 2 + own))
    all += area
    if (area > 1.5 * middle && area < 0.9 * oval) dented += area
  }
  return dented / all
}

function sizes(
  { width, height, first, from, to, object, count: total }: Runs,
  pixel: number,
  touching: number,
) {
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
  // A few objects always hold large shares, so the limit is three times the even one.
  if (total > 1 && largest > Math.max(0.4, 3 / total))
    advice.push({
      kind: 'large',
      text: `One object holds ${percent(largest)} of the marked area. It may be background or several touching objects.`,
    })
  if (touching > 0.2)
    advice.push({
      kind: 'touching',
      text: `${upper(percent(touching))} of the marked area is in large objects with dents. They may be several touching objects. Use split, and look at the outline.`,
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

/**
 * Advice about samples that a mean or a maximum was made from. `held` of `all` samples have the
 * largest value `top`. Cameras with 10, 12 or 14 bits write files with 16.
 */
export const clippedAdvice = (top: number, held: number, all: number): Advice[] =>
  top >= 255 && Number.isInteger(top) && Number.isInteger(Math.log2(top + 1)) && held > 0.01 * all
    ? [
        {
          kind: 'clipped',
          text: `${upper(percent(held / all))} of the measured samples are ${count(top)}, the largest value that the file or the camera can hold. They were brighter, so a mean is too low and the order of objects can be wrong.`,
        },
      ]
    : []

/**
 * Sums over one pixel in 16. They say how much of the colors a gray image does not show: 0 when all
 * colors follow the brightness, as in a gray picture or a slide with one stain.
 */
class Colors {
  readonly sums = new Float64Array(10)
  add({ x, y, width, height, stride, channels, data }: Tile) {
    const { sums } = this
    for (let row = (4 - (y % 4)) % 4; row < height; row += 4)
      for (let column = (4 - (x % 4)) % 4; column < width; column += 4) {
        const i = row * stride + column * channels
        const red = Number(data[i])
        const green = Number(data[i + 1])
        const blue = Number(data[i + 2])
        const sum = red + green + blue
        if (sum - sum !== 0) continue
        sums[0] = (sums[0] ?? 0) + 1
        sums[1] = (sums[1] ?? 0) + red
        sums[2] = (sums[2] ?? 0) + green
        sums[3] = (sums[3] ?? 0) + blue
        sums[4] = (sums[4] ?? 0) + red * red
        sums[5] = (sums[5] ?? 0) + green * green
        sums[6] = (sums[6] ?? 0) + blue * blue
        sums[7] = (sums[7] ?? 0) + red * green
        sums[8] = (sums[8] ?? 0) + red * blue
        sums[9] = (sums[9] ?? 0) + green * blue
      }
  }
  /** The share of the color differences that a straight line through gray leaves over. */
  lost() {
    const [n = 0, r = 0, g = 0, b = 0, rr = 0, gg = 0, bb = 0, rg = 0, rb = 0, gb = 0] = this.sums
    const [red, green, blue] = [rr - (r * r) / n, gg - (g * g) / n, bb - (b * b) / n]
    const [redGreen, redBlue, greenBlue] = [rg - (r * g) / n, rb - (r * b) / n, gb - (g * b) / n]
    const withGray = [
      rec709Luma(red, redGreen, redBlue),
      rec709Luma(redGreen, green, greenBlue),
      rec709Luma(redBlue, greenBlue, blue),
    ] as const
    const gray = rec709Luma(...withGray)
    const all = red + green + blue
    return gray > 0 ? 1 - withGray.reduce((sum, value) => sum + value * value, 0) / gray / all : 0
  }
}

/**
 * Missing and clipped samples in the part of the input that a result reads. `share` is true when
 * the result is a share of all pixels, and `gray` when a step reads the colors as gray.
 */
export function sampleQuality(
  context: Context,
  input: Step,
  part: Area,
  { share, gray }: { readonly share: boolean; readonly gray: boolean },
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
  const colors = gray && kind === 'color' ? new Colors() : undefined
  return ownValue(context, {
    key: `${image.key}:samples${share ? ' share' : ''}${colors ? ' gray' : ''}`,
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
        colors?.add(tile)
      },
      finish: () =>
        lost(
          states,
          image.width * image.height,
          share,
          colors !== undefined && colors.lost() > 0.2,
        ),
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
  share: boolean,
  colorful: boolean,
): Finding {
  const advice: Advice[] = []
  const holes = Math.max(...states.map((state) => state.holes)) / all
  if (holes > 0.5 || (share && holes > 0.1))
    advice.push({
      kind: 'missing',
      text:
        holes === 1
          ? 'Every sample is missing. Choose a region that has values.'
          : share
            ? `${upper(percent(holes))} of the samples are missing and count as not marked. For the share of the samples that are present, divide by ${short(1 - holes)}, or choose a region without gaps.`
            : `${upper(percent(holes))} of the samples are missing. Choose a region that has values.`,
    })
  // A picture of two values, such as a stored mask, is not clipped.
  const clipped = states
    .filter(({ white, between }) => white && between > 0.05 * all)
    .sort((a, b) => b.top - a.top)[0]
  const text = [
    ...(holes ? [`${upper(percent(holes))} of the samples are missing.`] : []),
    ...(clipped && clipped.top > 0.01 * all
      ? [
          `${upper(percent(clipped.top / all))} of the samples are ${count(clipped.white)}, the largest value that the file can hold.`,
        ]
      : []),
  ]
  return new Finding(text.join(' '), advice, colorful)
}
