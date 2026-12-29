import type { PixelColorSemantics } from '../color.ts'
import { blankTile, is64Bit, pixelBytes } from '../engine/tile.ts'
import type { Area, EngineImage, EngineValue, Samples, SampleType, Tile } from '../engine/types.ts'
import { ImageError, invalidInput } from '../errors.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import type { ResizeOptions } from '../pipeline.ts'
import type {
  ScientificAxisCoordinates,
  ScientificAxisDescriptor,
  ScientificComponentKind,
  ScientificConversion,
} from '../scientific/dataset.ts'
import type { DisplayWindow } from '../scientific/sample-display.ts'
import { type Inside, stepFailure } from './definitions.ts'
import type { LookPicture } from './results/look.ts'
import type { Finding, Reads } from './shared/findings.ts'
import type { Rows } from './shared/runs.ts'
import type { Markers } from './shared/window.ts'
import type { Table } from './table.ts'

export { kindNames } from './definitions.ts'

/** Values shown as black and white. */
export type Range = readonly [black: number, white: number]

export interface Component {
  readonly id: string
  readonly kind: ScientificComponentKind
  readonly name?: string
  readonly unit?: string
  readonly missing: Markers
  /** Display bytes indexed by a gray sample scaled to the length of this table. */
  readonly grayCurve?: Uint8Array
  /** Set when the samples are the numbers of the file, which stand for other values. */
  readonly conversion?: ScientificConversion
  /** The file says that 0 is white, so a picture shows larger values darker. */
  readonly whiteIsZero?: true
}

/** Where the pixels of a step lie in the source. */
export interface Layout {
  /** The first pixel, in pixels of the level that was read. */
  readonly x: number
  readonly y: number
  /**
   * Full-resolution pixels under one pixel. Positions and areas use this. Negative when the pixels
   * of this step run against those of the source. Then `x` and `y` are negative as well.
   */
  readonly scaleX: number
  readonly scaleY: number
  /** The same, as the whole number that the file meant. 7981 / 3991 is meant to be 2. */
  readonly factorX: number
  readonly factorY: number
  readonly axes: readonly [ScientificAxisDescriptor, ScientificAxisDescriptor]
  /** After a quarter turn, the columns of this step are rows of the source. */
  readonly swapped?: true
  /**
   * Names the picture whose pixels are counted, when a step made one. Without it, positions belong
   * to the source.
   */
  readonly picture?: string
}

export interface OtherAxis {
  /** The name that `at` uses. */
  readonly key: string
  /** Cut to the positions that were opened. */
  readonly axis: ScientificAxisDescriptor
  /** Positions in the file, when the first one was taken because nobody chose. */
  readonly unchosen?: number
}

export interface MapPlace {
  readonly epsg?: number
  readonly wkt?: string
  /** False when the grid is turned or bent, so that `Place` cannot state it. */
  readonly straight: boolean
  /** A quarter turn swapped two straight axes. Their steps still have map units. */
  readonly swapped?: boolean
}

/** An automatic choice. A saved program keeps the rule if its number would lose digits. */
export interface Automatic {
  readonly step: number
  /** Its name, or the names that lead to it. */
  readonly parameter: string | readonly string[]
  readonly value: EngineValue<number | bigint>
  /** The path of a second image's `steps` in the program. Only the session sets it. */
  readonly within?: readonly (string | number)[]
}

/** Samples that a step counts for its line in the report. */
export interface Counted {
  readonly step: number
  /** Nothing when the result does not read what this needs. */
  readonly value: (reads: Reads) => EngineValue<Finding> | undefined
}

/** What one step gives to the next one: an image, and what is known about it. */
export interface Step {
  /** Read a chosen component before dividing the colors by opacity. */
  readonly image: EngineImage & {
    readonly associated?: EngineImage
    /**
     * Both write float32 and compute in float64. Measurements on packed input have always
     * returned float64. After a mask or a filter, keep the existing float32 output instead.
     */
    readonly compact?: 'packed' | 'filtered'
  }
  /** A gray photo becomes RGB for padding. Measure the gray samples inside the border. */
  readonly grayContent?: (tile: Tile) => Tile
  readonly components: readonly Component[]
  readonly layout: Layout
  /** Known black and white of each component. Omitted for measured samples. */
  readonly ranges?: readonly Range[]
  /** Black and white of the file for these samples. Pictures use it when no range is chosen. */
  readonly window?: DisplayWindow
  /** The table of the last step that measures. */
  readonly table?: EngineValue<Table>
  /** What the last step that measures found beside its numbers, for the report. */
  readonly found?: EngineValue<Finding>
  /** One picture with a row for each place that a comparison found. Its code loads when asked. */
  readonly sheet?: (platform: PreviewPlatform) => Promise<EngineValue<LookPicture>>
  /** The objects of this step as an image that costs less to read than `image`. */
  readonly objects?: Step
  /** The marked pixels or numbered objects as parts of rows. Later steps need no pass over them. */
  readonly runs?: EngineValue<Rows>
  /** One row for each object of `runs`, in the same order. */
  readonly measured?: EngineValue<Table>
  /** Earlier images at the size of this step. Set by a step that changes the size. */
  readonly earlier?: ReadonlyMap<string, Step>
  /** Color of the decoded photo before any drawing or sample transformation. */
  readonly photoColor?: PixelColorSemantics
  /** A high-depth photo whose samples need normalization before a resize. */
  readonly normalizeDepth?: true
  /** Only for a photo as the file holds it. The photo pipeline makes a part of it smaller. */
  readonly smaller?: (size: SmallerSize, area: Area) => SmallerPhoto | undefined
  /** Type of the samples in the file, whatever the steps made of them. */
  readonly stored?: SampleType
  /** How the file turns its numbers into values, as a sentence for the report. */
  readonly meaning?: string
  /** The place on a map that the file states. */
  readonly map?: MapPlace
  /** The file stores the southern row of a map first. Pictures are drawn with the northern one. */
  readonly southFirst?: true
  readonly automatic: readonly Automatic[]
  /** Counts over the pixels that a result reads. Later steps keep them, unlike `found`. */
  readonly counted?: readonly Counted[]
  /** Conditions of every result. Each gives `Unmet` when it does not hold. */
  readonly checks?: readonly EngineValue<Unmet | undefined>[]
  /**
   * Every plane of some axes, opened with `at: { z: 'all' }`. The last axis changes first. A block
   * works on each plane, and one with `planes` on all of them.
   */
  readonly planes?: { readonly axes: readonly string[]; readonly steps: readonly Step[] }
  /** The axes besides the two of the image. */
  readonly others?: readonly OtherAxis[]
  /** Plain sentences for the report. */
  readonly notes: readonly (string | (() => string | undefined))[]
  /** Sentences about the file that only decoding shows. Call them after the samples were read. */
  readonly onceRead?: readonly (() => string | undefined)[]
  /** What a careful person would check. The report shows one of each kind. */
  readonly advice?: readonly Advice[]
}

/** A `CHECK` line of the report. */
export interface Advice {
  readonly kind:
    | 'plane'
    | 'empty'
    | 'small'
    | 'large'
    | 'touching'
    | 'marked'
    | 'clipped'
    | 'gray'
    | 'missing'
    | 'rough'
    | 'border'
    | 'page'
    | 'angle'
    | 'corners'
    | 'light'
    | 'specks'
  readonly text: string
}

/** A size, and what `resize()` needs to make it. */
export interface SmallerSize {
  readonly width: number
  readonly height: number
  readonly deep?: boolean
  readonly resize: ResizeOptions
}

/** A smaller photo as a source of its own. */
export type SmallerPhoto = Pick<EngineImage, 'type' | 'kind' | 'tile' | 'forward' | 'compute'> & {
  readonly components: readonly Component[]
  readonly ranges: readonly Range[]
  /** What `compute` needs. A view keeps the whole smaller photo here. */
  readonly values?: readonly EngineValue[]
}

/** The place of a step in its program. */
export interface Context {
  /** Shared by the planes of a step that converts whole numbers to float64. */
  readonly precision?: { check: boolean; rounded: boolean; readonly inputs: readonly Step[] }
  /** Full size output pixels per preview pixel. */
  readonly viewScale?: number
  /** The final resize can keep deep colors or a single value for a palette. */
  readonly resizeFor?: 'deep' | 'palette'
  /** Counts from 1. */
  readonly step: number
  readonly block: string
  /** Earlier images by name, and `source`. */
  readonly images: ReadonlyMap<string, Step>
  /** The second images of the step, by parameter or by their name in a formula. */
  readonly others?: ReadonlyMap<string, Step>
  /** A smaller stored level for an opened image in a montage. */
  readonly panel?: (step: Step, side: number) => Promise<{ step: Step; level: number } | undefined>
  /** The JSON of a second image as the program writes it, for an error that says what to add. */
  readonly written?: (id: string) => string | undefined
  /** The step that uses this program, when it belongs to a second image. */
  readonly inside?: Inside
}

/** A result is not as the program says. */
export class Unmet {
  readonly #context: Context
  readonly #text: string
  constructor(context: Context, text: string) {
    this.#context = context
    this.#text = text
  }
  /** The failure of the step, with the report of the result when there is one. */
  failure(report?: string) {
    const text = report === undefined ? this.#text : `${this.#text}\n${report}`
    return failureAt(this.#context, new ImageError('EXPECT_FAILED', text))
  }
}

/** Report a failure under a step. */
export const failureAt = ({ step, block, inside }: Context, error: unknown) =>
  stepFailure(step, block, error, inside)

/** Turns a step of a program into images and values. Nothing is read here. */
export type Connect = (
  input: Step,
  values: OperationJsonObject,
  context: Context,
) => Step | Promise<Step>

/** What kernels write. 64-bit whole numbers are only read. */
export type NumberSamples = Exclude<Samples, BigInt64Array | BigUint64Array>

/** Check the original samples once, until the first one loses digits. */
function checkPrecision({ precision }: Context, tile: Tile, image: EngineImage | undefined) {
  if (!precision?.check || precision.rounded || !is64Bit(tile.data)) return
  const { data, width, height, stride, channels } = tile
  const components = precision.inputs.find((input) => input.image === image)?.components
  for (let y = 0; y < height; y++)
    for (let x = 0, at = y * stride; x < width * channels; x++, at++) {
      const value = data[at] ?? 0n
      const n = Number(value)
      if (
        !Number.isSafeInteger(n) &&
        (BigInt(n) !== value || BigInt(String(n)) !== value) &&
        !components?.[x % channels]?.missing.includes(value)
      ) {
        precision.rounded = true
        return
      }
    }
}

/** Report a failure under the step that computes the pixels. */
export function ownImage(context: Context, image: Omit<EngineImage, 'name'>): EngineImage {
  return {
    ...image,
    name: context.block,
    async compute(area, inputs, values, signal) {
      try {
        if (context.precision?.check)
          for (const [i, tile] of inputs.entries())
            if (tile) checkPrecision(context, tile, image.inputs[i])
        return await image.compute(area, inputs, values, signal)
      } catch (error) {
        throw signal?.aborted ? error : failureAt(context, error)
      }
    },
  }
}

export function ownValue<T>(
  context: Context,
  { begin, ...value }: Omit<EngineValue<T>, 'name'> & { readonly name?: string },
): EngineValue<T> {
  const attempt = async <R>(work: () => R | Promise<R>) => {
    try {
      return await work()
    } catch (error) {
      throw failureAt(context, error)
    }
  }
  return {
    name: context.block,
    ...value,
    begin(needs, grow) {
      const scan = begin(needs, grow)
      const { add } = scan
      return {
        ...(add
          ? {
              add: (tile: Tile) =>
                attempt(() => {
                  if (context.precision?.check) checkPrecision(context, tile, value.image)
                  return add(tile)
                }),
            }
          : {}),
        finish: () => attempt(() => scan.finish()),
        ...(scan.stop ? { stop: () => scan.stop?.() } : {}),
      }
    },
  }
}

/** A value made from other values. */
export const derived = <T>(
  context: Context,
  key: string,
  needs: readonly EngineValue[],
  make: (needs: readonly unknown[], grow: (bytes: number) => void) => T,
  bytes = 0,
): EngineValue<T> =>
  ownValue(context, {
    key,
    needs,
    block: 0,
    bytes,
    ...(needs.length && needs.every(({ summary }) => summary) ? { summary: true } : {}),
    begin: (made, grow) => ({ finish: () => make(made, grow) }),
  })

/** A finished value that a kernel needs. */
export function given<T>(value: unknown, type: abstract new (...input: never) => T): T {
  if (value instanceof type) return value
  throw invalidInput('A step got a value of the wrong type')
}

/** The same text for the same parameters, whatever order they were written in. */
export const stepKey = ({ image }: Step, { block, others }: Context, values: OperationJsonObject) =>
  [
    `${image.key}/${block}${JSON.stringify(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1)))}`,
    // The text of a second image does not say which file it reads.
    ...Array.from(others ?? [], ([id, other]) => `${id}: (${other.image.key})`),
  ].join(' ')

/** Grow an area and stay inside the image. */
export function around(image: EngineImage, area: Area, reachX: number, reachY = reachX): Area {
  const x = Math.max(0, area.x - reachX)
  const y = Math.max(0, area.y - reachY)
  return {
    x,
    y,
    width: Math.min(image.width, area.x + area.width + reachX) - x,
    height: Math.min(image.height, area.y + area.height + reachY) - y,
  }
}

/** A filter that preserves the output type of its input. */
export function filteredOutput(image: Step['image']) {
  return image.compact ? { compact: 'filtered' as const } : {}
}

/** An image of one component whose pixels depend on one input and some neighbours. */
export function pixelImage(
  context: Context,
  input: EngineImage,
  {
    reach: [reachX, reachY] = [0, 0],
    ...rest
  }: Pick<EngineImage, 'key' | 'type' | 'kind'> &
    Partial<Pick<EngineImage, 'channels' | 'keep' | 'values' | 'scratch'>> & {
      readonly reach?: readonly [x: number, y: number]
    },
  run: (input: Tile, area: Area, output: NumberSamples, values: readonly unknown[]) => void,
): EngineImage {
  const { width, height, place } = input
  return ownImage(context, {
    channels: 1,
    keep: false,
    values: [],
    ...rest,
    width,
    height,
    place,
    inputs: [input],
    needs: (area) => around(input, area, reachX, reachY),
    compute(area, [tile], values) {
      const output = blankTile({ channels: 1, ...rest }, area)
      const { data } = output
      if (!tile || is64Bit(data)) throw invalidInput(`${context.block} cannot use this image`)
      run(tile, area, data, values)
      return output
    },
  })
}

function subset(from: ScientificAxisCoordinates, start: number, length: number) {
  const end = start + length
  if (from.type === 'labels') return { ...from, values: from.values.slice(start, end) }
  if (from.type === 'lookup') return { ...from, values: from.values.slice(start, end) }
  const { origin, step } = from.type === 'linear' ? from : { origin: 0, step: 1 }
  // An index axis that starts later has linear coordinates.
  return start || from.type === 'linear'
    ? { type: 'linear' as const, origin: origin + start * step, step }
    : from
}

/**
 * Give an axis other positions. The pixels of an index axis are counted, so their positions have no
 * unit, also when the file names one.
 */
export function movedAxis(
  { entries: _entries, unit, ...axis }: ScientificAxisDescriptor,
  length: number,
  coordinates: ScientificAxisCoordinates,
): ScientificAxisDescriptor {
  const counted = axis.coordinates.type === 'index' && coordinates.type === 'linear'
  return { ...axis, ...(unit && !counted ? { unit } : {}), length, coordinates }
}

export function cutAxis(axis: ScientificAxisDescriptor, start: number, length: number) {
  const { entries } = axis
  return {
    ...movedAxis(axis, length, subset(axis.coordinates, start, length)),
    ...(entries ? { entries: entries.slice(start, start + length) } : {}),
  }
}

/** What is known about the objects and the file of a step no longer holds when its pixels change. */
export function withoutObjects(step: Step) {
  const {
    table: _table,
    found: _found,
    objects: _objects,
    runs: _runs,
    measured: _measured,
    smaller: _smaller,
    grayContent: _grayContent,
    window: _window,
    ...rest
  } = step
  return rest
}

/** The window of a step, for a step with the same kind of values. */
export const windowOf = ({ window }: Step): Pick<Step, 'window'> => (window ? { window } : {})

/** Forget the window, because a range was chosen. */
export function withoutWindow({ window: _window, ...rest }: Step): Step {
  return rest
}

/** Change an image, and in the same way every plane that was opened with it. */
export function eachPlane(step: Step, change: (step: Step) => Step): Step {
  const { planes } = step
  return {
    ...change(step),
    ...(planes ? { planes: { ...planes, steps: planes.steps.map(change) } } : {}),
  }
}

/** Keep a rectangle, given in pixels of this step. No samples are copied. */
export function cut(context: Context, step: Step, key: string, area: Area): Step {
  const { image, layout, ...rest } = withoutObjects(step)
  const { smaller } = step
  const { x, y, width, height } = area
  if (x === 0 && y === 0 && width === image.width && height === image.height) return step
  const {
    tile: _tile,
    forward: _forward,
    ahead: _ahead,
    scratch: _scratch,
    associated,
    place,
    ...shape
  } = image
  const [across, down] = layout.axes
  return {
    ...rest,
    ...windowOf(step),
    image: {
      ...ownImage(context, {
        ...shape,
        key,
        width,
        height,
        place: { ...place, x: place.x + x * place.stepX, y: place.y + y * place.stepY },
        keep: false,
        inputs: [image],
        values: [],
        needs: (part) => ({ ...part, x: part.x + x, y: part.y + y }),
        compute(part, [tile]) {
          if (!tile) throw invalidInput('A region needs an image')
          return { ...tile, x: part.x, y: part.y }
        },
      }),
      ...(associated
        ? { associated: cut(context, { ...step, image: associated }, `${key} stored`, area).image }
        : {}),
    },
    layout: {
      ...layout,
      x: layout.x + x,
      y: layout.y + y,
      axes: [cutAxis(across, x, width), cutAxis(down, y, height)],
    },
    ...(smaller
      ? { smaller: (size, part) => smaller(size, { ...part, x: part.x + x, y: part.y + y }) }
      : {}),
  }
}

export const notesOf = (notes: Step['notes']) =>
  notes.flatMap((note) => (typeof note === 'string' ? note : (note() ?? [])))

/** What was found while the samples of a step were read, each sentence once. */
export const foundOnceRead = ({ onceRead = [] }: Pick<Step, 'onceRead'>): string[] => [
  ...new Set(onceRead.flatMap((find) => find() ?? [])),
]

/** True when one pixel of a step is one full-resolution pixel. */
export const isExact = ({ layout }: Step) =>
  Math.abs(layout.scaleX) === 1 && Math.abs(layout.scaleY) === 1

/** Full-resolution pixels that one pixel covers. */
export const pixelArea = ({ scaleX, scaleY }: Layout) => Math.abs(scaleX * scaleY)

// A scale such as 1003 / 700 is rounded. A border on a pixel must not take in the next one.
const near = 1e-6

/** The part of `other` that lies under `step`, when both have pixels of one size. */
export function under(context: Context, { image, layout }: Step, other: Step): Step | undefined {
  const { width, height } = image
  // After a resize, both can start between two pixels of the source.
  const x = Math.round(layout.x - other.layout.x)
  const y = Math.round(layout.y - other.layout.y)
  if (
    layout.scaleX !== other.layout.scaleX ||
    layout.scaleY !== other.layout.scaleY ||
    layout.swapped !== other.layout.swapped ||
    layout.picture !== other.layout.picture ||
    x < 0 ||
    y < 0 ||
    x + width > other.image.width ||
    y + height > other.image.height
  )
    return
  const key = `${other.image.key}/under ${x} ${y} ${width} ${height}`
  return cut(context, other, key, { x, y, width, height })
}

/** A rectangle of a step as whole full-resolution pixels of the source. */
export function sourceArea({ x, y, scaleX, scaleY, swapped }: Layout, area: Area): Area {
  const side = (first: number, count: number, scale: number) => {
    const [a, b] = [first * scale, (first + count) * scale]
    const start = Math.floor(Math.min(a, b) + near)
    return [start, Math.ceil(Math.max(a, b) - near) - start] as const
  }
  const across = side(x + area.x, area.width, scaleX)
  const down = side(y + area.y, area.height, scaleY)
  const [[left, width], [top, height]] = swapped ? [down, across] : [across, down]
  return { x: left, y: top, width, height }
}

/** A point of a step in full-resolution pixels of the source. */
export function sourcePoint(
  { x, y, scaleX, scaleY, swapped }: Layout,
  across: number,
  down: number,
) {
  const [a, b] = [(x + across) * scaleX, (y + down) * scaleY]
  return swapped ? ([b, a] as const) : ([a, b] as const)
}

/** A point of the source in pixels of a step. */
export function stepPoint({ x, y, scaleX, scaleY, swapped }: Layout, across: number, down: number) {
  const [a, b] = swapped ? [down, across] : [across, down]
  return [a / scaleX - x, b / scaleY - y] as const
}

const pictureAxis = (id: string, length: number): ScientificAxisDescriptor => ({
  id,
  length,
  kind: 'space',
  coordinates: { type: 'index' },
})

/** Positions that count the pixels of a new picture. */
export const pictureLayout = (picture: string, width: number, height: number): Layout => ({
  ...{ x: 0, y: 0, scaleX: 1, scaleY: 1, factorX: 1, factorY: 1 },
  axes: [pictureAxis('x', width), pictureAxis('y', height)],
  picture,
})

export const wholeArea = ({ width, height }: EngineImage): Area => ({ x: 0, y: 0, width, height })

/** All bytes of an image in memory. */
export const imageBytes = (image: EngineImage) => image.width * image.height * pixelBytes(image)

export const componentList = (components: readonly Component[]) =>
  components.map(({ id }, i) => `${i} (${id})`).join(', ')

/** The components without transparency. */
export const colors = ({ components }: Step) =>
  components.at(-1)?.kind === 'alpha' && components.length > 1
    ? components.slice(0, -1)
    : components

export const isWide = (type: SampleType) => type === 'int64' || type === 'uint64'

/** A step that keeps the position of its input and has one component. */
export function oneComponent(
  input: Step,
  image: EngineImage,
  component: Component,
  range?: Range,
): Step {
  const { ranges: _ranges, ...rest } = withoutObjects(input)
  const compact = input.image.compact === 'filtered' && image.type === 'float64'
  return {
    ...rest,
    image: compact ? { ...image, compact: 'filtered' } : image,
    components: [component],
    ...(range ? { ranges: [range] } : {}),
  }
}

/** Wait until the step has read a sample that loses digits. */
export function digitsNote(
  { type }: EngineImage,
  { step, block, precision }: Context,
  check = true,
) {
  if (!isWide(type) || !precision) return []
  precision.check ||= check
  return [
    () =>
      precision.rounded
        ? `Step ${step} (${block}) calculates in float64. Some whole numbers are outside the safe range and can lose their last digits. Use extract for the stored values.`
        : undefined,
  ]
}
