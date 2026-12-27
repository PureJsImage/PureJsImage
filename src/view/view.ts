import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { type ConnectOptions, checkFlat, connector } from '../blocks/connect.ts'
import { copySamples, outputShape, type PixelsResult } from '../blocks/results/pixels.ts'
import { rangeOf } from '../blocks/shared/histogram.ts'
import { blackAndWhite, isGray, painter, shownChannels } from '../blocks/shared/paint.ts'
import { northFirst } from '../blocks/shared/turn.ts'
import { firstOf, type Opening, type Request } from '../blocks/sources.ts'
import {
  type Context,
  cut,
  foundOnceRead,
  given,
  notesOf,
  type Range,
  type Step,
  sourceArea,
  wholeArea,
  withoutWindow,
} from '../blocks/step.ts'
import { refusalOf } from '../engine/engine.ts'
import { before, valuesOf } from '../engine/plan.ts'
import { blankTile } from '../engine/tile.ts'
import type { Area, EngineImage, EngineValue, ImageKind, Tile } from '../engine/types.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { kept } from './answers.ts'
import { stripRows } from './copies.ts'
import { halfOf, halved } from './halve.ts'
import { tooLarge } from './levels.ts'
import type { OpenFile } from './open-file.ts'
import { type PicturePlace, placeOf } from './place.ts'
import {
  levelsOf,
  marked,
  type ProgramLevels,
  replaceValues,
  startOf,
  summariesOf,
} from './program.ts'
import { toRgba } from './rgba.ts'

export interface ViewOptions {
  /** Side of a tile in pixels, from 64 to 4096. Defaults to 256. */
  readonly tileSize?: number
  /**
   * Where the smaller copies go that the file does not store. `memory` is the default. With
   * `disk` they go to private storage of the browser, or to a temporary file in Node.js, until
   * `close()`. This saves the memory of the copies, but not of decoding. The file is about as large
   * as the copies: up to 4/3 of the decoded image. The system may still count recently used parts
   * of it as memory. Reading a tile takes a little longer. Browsers offer this to workers only.
   * Without such storage, or when writing fails, the copies stay in memory.
   */
  readonly store?: 'memory' | 'disk' | undefined
  /** Closes the view. */
  readonly signal?: AbortSignal
}

/** What a caller inside the library can fix. */
export interface ViewSettings extends ViewOptions {
  /**
   * Black and white for all levels, in the unit of the samples, or `auto` to measure them. Without
   * it a window of the file is used, and only samples that have no usual range are measured.
   */
  readonly range?: Range | 'auto' | undefined
  /**
   * For one picture with this many source pixels under each of its pixels. The view starts at the
   * level that such a picture needs, and copies of larger ones are not kept.
   */
  readonly scale?: number
}

export interface ViewLevel {
  readonly width: number
  readonly height: number
  /** Full-resolution pixels under one pixel. */
  readonly scale: number
  readonly columns: number
  readonly rows: number
  /** `stored` comes from the file. `reduced` was made from a larger level. */
  readonly source: 'stored' | 'reduced'
  /** False when a program ran on smaller samples. The picture is a preview then. */
  readonly exact: boolean
}

export interface ViewTile {
  readonly width: number
  readonly height: number
  /** For the screen. */
  readonly rgba: Uint8ClampedArray<ArrayBuffer>
  /**
   * The values that became black and white. Omitted for numbered objects, and for colors that are
   * shown as they are.
   */
  readonly range?: readonly [black: number, white: number]
  /** The exact samples. */
  pixels(): PixelsResult
}

export interface TileRequest {
  readonly level: number
  readonly x: number
  readonly y: number
  readonly signal?: AbortSignal
}

/** One image at any zoom, in tiles. */
export interface ImageView extends PicturePlace {
  readonly width: number
  readonly height: number
  readonly tileSize: number
  readonly kind: ImageKind
  readonly pixelSize?: { readonly x: number; readonly y: number; readonly unit: string }
  /** Level 0 is full size. Each next level is half. Missing levels are filled in. */
  readonly levels: readonly ViewLevel[]
  /**
   * What was decided, as plain sentences. A note about the samples can appear after a tile was read.
   */
  readonly notes: readonly string[]
  tile(at: TileRequest): Promise<ViewTile>
  /** Stop all work, and close the file and every temporary file. */
  close(): Promise<void>
}

export interface ReadView extends ImageView {
  readonly warnings: readonly string[]
}

const context: Context = { step: 0, block: 'view', images: new Map() }

/**
 * An automatic value comes from the whole image up to this many pixels. For a larger one it comes
 * from the largest level that is quick to read.
 */
const wholePixels = 2 ** 25
const valuePixels = 2 ** 23
/** The range of the display needs less care than a threshold, and the first picture waits for it. */
const rangePixels = 2 ** 20
/** A step that needs a whole level reads at most this many pixels of it. */
const passPixels = 2 ** 28
/** Tiles that are worked on at the same time, while others wait for bytes. */
const mostActive = 4

/** Take the newest request first, except where a decoder needs rows in order. */
class Turns {
  readonly #most: number
  readonly #waiting: { start: () => void; row: number }[] = []
  #active = 0
  constructor(most: number) {
    this.#most = most
  }
  async take(signal: AbortSignal | undefined, row = 0) {
    signal?.throwIfAborted()
    if (!row && this.#active < this.#most) {
      this.#active++
      return
    }
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', leave)
        this.#active++
        resolve()
      }
      const leave = () => {
        this.#waiting.splice(this.#waiting.indexOf(job), 1)
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', leave, { once: true })
      const job = { start, row }
      this.#waiting.push(job)
      if (this.#active < this.#most && this.#waiting.length === 1)
        queueMicrotask(() => this.#next())
    })
  }
  leave() {
    this.#active--
    this.#next()
  }
  #next() {
    // A forward decoder must finish strips from top to bottom. A later row
    // would discard every skipped row and force the decoder to start over.
    let at = this.#waiting.length - 1
    let first = this.#waiting[at]
    if (!first || this.#active >= this.#most) return
    for (let i = at - 1; first.row && i >= 0; i--) {
      const job = this.#waiting[i]
      if (job && job.row < first.row) {
        first = job
        at = i
      }
    }
    this.#waiting.splice(at, 1)
    first.start()
  }
}

function readsForward(image: EngineImage): boolean {
  return !!image.forward || image.inputs.some(readsForward)
}

/** The program on one level. */
interface Shown {
  readonly step: Step
  readonly exact: boolean
  readonly source: 'stored' | 'reduced'
}

/** The largest level with at most `pixels` pixels, or the smallest level. */
const levelWith = (steps: readonly Step[], pixels: number) => {
  const found = steps.findIndex(({ image }) => image.width * image.height <= pixels)
  return found < 0 ? steps.length - 1 : found
}

const deciderOf = (steps: readonly Step[]) =>
  levelWith(steps, wholePixels) ? levelWith(steps, valuePixels) : 0

export const levelCount = ({ width, height }: EngineImage, tileSize: number) => {
  let count = 1
  for (let side = Math.max(width, height); side > tileSize; side = halfOf(side)) count++
  return count
}

/**
 * Run the program on every level. Numbers about the whole image come from one level for all, so
 * that tiles fit together at every zoom. When the program cannot give a level the right size, the
 * larger result is halved.
 */
export async function runOnLevels(
  program: Request,
  main: Opening,
  sources: Pick<ProgramLevels, 'levels' | 'at'>,
  {
    count,
    skip,
    largest = 0,
  }: {
    readonly count: number
    readonly skip: number
    /** The first level of the answer. */
    readonly largest?: number
  },
): Promise<readonly Shown[]> {
  const { steps } = program
  const montage = steps.some(({ block }) => block === 'montage')
  // A crop changes no samples.
  const plain = steps.every(({ block }) => block === 'region')
  const levels = sources.levels.slice(0, count)
  const run = (level: number, adapt?: ConnectOptions['adapt']) => {
    const from = sources.at(level, plain ? undefined : marked)
    return connector(from, main, { skip, viewScale: 2 ** level, ...(adapt ? { adapt } : {}) })(
      program,
    )
  }
  const decider = deciderOf(levels.map(({ step }) => step))
  const found: (readonly EngineValue[])[] = []
  const look = (next: Step, index: number, known: ReadonlySet<EngineImage>) => {
    found[index] = summariesOf(next, known)
    return next
  }
  // When a program cannot run on this level, each level decides for itself.
  if (!plain) await run(decider, look).catch(() => {})
  const decided = found.some((values) => values.length)
  const shown: Shown[] = []
  for (const [level, { step: source, origin }] of levels.entries()) {
    if (level < largest) continue
    const upper = shown.at(-1)
    const adapt = (next: Step, index: number, known: ReadonlySet<EngineImage>) => {
      const own = level === decider ? [] : summariesOf(next, known)
      const other = found[index] ?? []
      // A later edit can reuse even a cheap step, such as a flip, while its tiles fit.
      if (index < steps.length - 1 && !known.has(next.image)) next = kept(next)
      if (own.length !== other.length) return next
      const pairs = own.flatMap((value, i) => {
        const from = other[i]
        return from ? [[value, from] as const] : []
      })
      return replaceValues(next, new Map(pairs), ` as level ${decider}`)
    }
    const step = await run(level, adapt).catch((error: unknown) => {
      if (!upper) throw error
      return undefined
    })
    // A region can start in the middle of a pixel, and then it covers one more.
    // In a montage, rounding each cell separately can add a whole column of tiles.
    const near = (a: number, b: number) => a === b || (!montage && Math.abs(a - b) <= 1)
    const fits =
      step &&
      (!upper ||
        (near(step.image.width, halfOf(upper.step.image.width)) &&
          near(step.image.height, halfOf(upper.step.image.height))))
    if (step && fits) {
      const full = source.layout.factorX === 1 && source.layout.factorY === 1
      shown.push({
        step,
        exact: plain || (full && (decider === 0 || !decided)),
        source: origin,
      })
    } else if (upper)
      shown.push({ step: halved(upper.step), exact: upper.exact, source: 'reduced' })
  }
  return shown
}

/** An image of one rectangle, to plan what a single tile costs. */
function probe(image: EngineImage, area: Area): EngineValue {
  const { tile: _tile, forward: _forward, ...shape } = image
  const { width, height } = area
  return {
    key: `${image.key}:probe`,
    name: 'view',
    needs: [],
    block: Math.max(width, height),
    bytes: 0,
    image: {
      ...shape,
      key: `${image.key} probe`,
      width,
      height,
      keep: false,
      inputs: [image],
      values: [],
      needs: (part) => ({ ...part, x: part.x + area.x, y: part.y + area.y }),
      compute: () => blankTile(image, area),
    },
    begin: () => ({ finish: () => undefined }),
  }
}

/** A rectangle of a level. Tiles at the right and lower edge are smaller. */
const tileArea = ({ width, height }: EngineImage, size: number, x: number, y: number): Area => ({
  x: x * size,
  y: y * size,
  width: Math.min(size, width - x * size),
  height: Math.min(size, height - y * size),
})

/** The samples of a tile with their meaning, as `pixels()` gives them for a whole image. */
function samplesOf(step: Step, tile: Tile, full: Area): PixelsResult {
  const { components, image } = step
  const { x, y, width, height, data } = tile
  const { layout } = cut(context, step, 'tile', { x, y, width, height })
  const area = sourceArea(layout, { x: 0, y: 0, width, height })
  return {
    width,
    height,
    data,
    sampleType: outputShape(image).type,
    components: components.map(({ id, unit, conversion, missing }) => ({
      id,
      ...(unit ? { unit } : {}),
      ...(conversion ? { conversion } : {}),
      ...(missing.length ? { missing } : {}),
    })),
    axes: layout.axes,
    region: {
      x: area.x,
      y: area.y,
      // The last pixel of a halved odd side covers less than the others.
      width: Math.min(area.width, full.x + full.width - area.x),
      height: Math.min(area.height, full.y + full.height - area.y),
    },
  }
}

function pixelSizeOf({ layout: { axes } }: Step) {
  const [{ coordinates: x, unit }, { coordinates: y, unit: other }] = axes
  if (!unit || unit !== other || x.type !== 'linear' || y.type !== 'linear') return
  return { x: Math.abs(x.step), y: Math.abs(y.step), unit }
}

const listed = (names: readonly string[]) => [...new Set(names)].join(' and ')

/** Steps that need all of a level, and why that can be too much. `others` run at the same time. */
function passesOf(
  file: OpenFile,
  picture: EngineImage,
  area: Area,
  others: readonly EngineValue[],
) {
  const passes = new Set<EngineValue>()
  const visit = (value: EngineValue) => {
    // Numbers about the whole image come from one level for all.
    if (value.summary || passes.has(value)) return
    if (value.image) passes.add(value)
    before(value).forEach(visit)
  }
  valuesOf(picture).forEach(visit)
  if (!passes.size) return
  const { width, height } = picture
  const size = `${width.toLocaleString('en-US')} x ${height.toLocaleString('en-US')}`
  const refusal = limitExceeded(
    `${listed([...passes].map(({ name }) => name))} must read this whole level first, and ${size} pixels are over the limits. Add a region before it, or look at a smaller level.`,
  )
  const large = [...passes].some(({ image }) => image && image.width * image.height > passPixels)
  const fits = !large && !file.engine.plan([{ values: [probe(picture, area), ...others] }]).refusal
  return { refusal, fits }
}

const isLimit = (error: unknown) => error instanceof ImageError && error.code === 'LIMIT_EXCEEDED'

export function checkView({ tileSize = 256, store = 'memory' }: ViewOptions) {
  if (!Number.isInteger(tileSize) || tileSize < 64 || tileSize > 4096)
    throw invalidInput('Set "tileSize" to a whole number from 64 to 4096.')
  if (store !== 'memory' && store !== 'disk')
    throw invalidInput('Set "store" to "memory" or "disk".')
}

/** Photos above this size are better kept in a file while they are shown. */
const largeCopies = 160 * 2 ** 20

/** The levels that one picture needs: the last one with enough pixels, and the one of the range. */
function levelsFor(image: EngineImage, scale: number, fixed: boolean) {
  const enough = Math.max(0, Math.floor(Math.log2(scale)))
  if (fixed) return { largest: enough, count: enough + 1 }
  let measured = 0
  let { width, height } = image
  for (; width * height > rangePixels; measured++) {
    width = halfOf(width)
    height = halfOf(height)
  }
  return { largest: Math.min(enough, measured), count: measured + 1 }
}

/** Tiles of a program on an open file. `end` runs when the view closes. */
export async function viewOf(
  file: OpenFile,
  program: Request,
  { tileSize = 256, store = 'memory', signal, range, scale = 0 }: ViewSettings = {},
  end: () => Promise<void> = async () => {},
): Promise<ReadView> {
  // Nothing is read for this. It gives the size of the result, and a wrong program fails here.
  const main = firstOf(file.main, program)
  await file.open([program])
  const first = await connector(file.sources, file.main)(program)
  checkFlat(first)
  const fixed = range ? range !== 'auto' : !!(first.ranges || first.window)
  const { largest, count } = scale
    ? levelsFor(first.image, scale, fixed)
    : { largest: 0, count: levelCount(first.image, tileSize) }
  const { region, skip } = startOf(main.select.region, program.steps)
  const sources = await levelsOf(file, program, { count, store, region, largest })
  try {
    const shown = await runOnLevels(program, file.main, sources, { count, skip, largest })
    const notes = first.checks?.length ? ['A view does not check the conditions of expect.'] : []
    return await show(file, main, shown, sources, { tileSize, signal, range, notes }, end)
  } catch (error) {
    await sources.release()
    throw error
  }
}

/** Find out before the first tile whether everything fits, and then answer tiles. */
async function show(
  file: OpenFile,
  main: Opening,
  shown: readonly Shown[],
  sources: ProgramLevels,
  {
    tileSize,
    signal,
    range: wanted,
    notes: more,
  }: {
    readonly tileSize: number
    readonly signal: AbortSignal | undefined
    readonly range: ViewSettings['range']
    readonly notes: readonly string[]
  },
  end: () => Promise<void>,
): Promise<ReadView> {
  const { engine } = file
  const { memory } = engine
  const steps = shown.map(({ step }) => (wanted ? withoutWindow(step) : step))
  const smaller = steps[levelWith(steps, rangePixels)]
  if (!smaller) throw invalidInput('This image has no pixels')
  const range = rangeOf(context, smaller, wanted)
  let displayed = Float64Array.of()
  const strips = sources.strips.map((image) =>
    probe(image, { x: 0, y: 0, width: image.width, height: Math.min(stripRows, image.height) }),
  )

  const levels = shown.map(({ step: made, exact, source }, i) => {
    // A map is drawn with its northern row first.
    const step = northFirst(context, steps[i] ?? made)
    const { image, layout } = step
    const { tile: _tile, forward: _forward, scratch: _scratch, ...shape } = image
    /** The result, once the range of the display is known. */
    const picture: EngineImage = {
      ...shape,
      key: `${image.key} shown`,
      name: 'view',
      keep: false,
      inputs: [image],
      values: [range],
      needs: (area) => area,
      compute(_area, [tile], [found]) {
        if (!tile) throw invalidInput('A tile needs an image')
        displayed = given(found, Float64Array)
        return tile
      },
    }
    const { width, height } = image
    const facts: ViewLevel = Object.freeze({
      width,
      height,
      scale: layout.factorX,
      columns: Math.ceil(width / tileSize),
      rows: Math.ceil(height / tileSize),
      source,
      exact,
    })
    // A tile in the middle has neighbours on all sides.
    const middle = tileArea(image, tileSize, (facts.columns - 1) >> 1, (facts.rows - 1) >> 1)
    return {
      step,
      picture,
      middle,
      facts,
      passes: passesOf(file, picture, middle, strips),
      paint: painter(step),
      reader: engine.view(picture),
      forward: readsForward(image),
      /** Tiles that are being made. */
      active: 0,
    }
  })
  const [full] = levels
  if (!full) throw invalidInput('This image has no pixels')

  const largest = levels.find(({ passes }) => passes?.fits !== false)
  const tile = largest ? [probe(largest.picture, largest.middle)] : []
  const plan = engine.plan([{ values: [...tile, ...strips] }])
  const refused = refusalOf(plan, memory.limit)
  if (refused) {
    for (const { reader } of levels) reader.close()
    // Without the copies there would be enough room.
    const copies = sources.memoryBytes()
    const enough = copies ? plan.refusal?.enough() : undefined
    throw enough ? tooLarge(enough, memory.limit, 'memory') : refused
  }
  const work = Math.max(1, plan.peakBytes - memory.busy - memory.idle)
  const free = (memory.limit * 7) / 8 - memory.busy
  const turns = new Turns(
    levels.some((level) => level.forward)
      ? 1
      : Math.min(mostActive, Math.max(1, Math.floor(free / work))),
  )

  const stop = new AbortController()
  const running = new Set<Promise<unknown>>()
  const whole = file.sources.source(main).step(1)
  const area = sourceArea(whole.layout, wholeArea(whole.image))
  const { step: result } = full
  const { kind } = result.image
  // Colors that are measured, or that got a range, do not look as they are stored.
  const ranged = isGray(result) || (kind === 'color' && (!!wanted || !result.ranges))

  type Level = (typeof levels)[number]

  async function read(level: Level, place: Area, signal: AbortSignal) {
    // Tiles that wait for a pass must not keep the others from being drawn.
    await level.reader.ready(signal)
    await sources.ready(level.picture, place, signal)
    await turns.take(signal, level.forward ? place.y + 1 : 0)
    try {
      return await level.reader.read(place, signal)
    } finally {
      turns.leave()
    }
  }

  /** What was found in a level stays for its next tile. Give it back when another needs the room. */
  function letGo() {
    for (const level of levels) {
      if (level.active) continue
      level.reader.close()
      level.reader = engine.view(level.picture)
    }
  }

  async function draw({ level: index, x, y, signal: own }: TileRequest): Promise<ViewTile> {
    const level = levels[index]
    if (!level) throw invalidInput(`There is no level ${index}. Use 0 to ${levels.length - 1}.`)
    const { step, picture, passes, facts, paint } = level
    const { columns, rows } = facts
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= columns || y >= rows)
      throw invalidInput(
        `Level ${index} has no tile ${x}, ${y}. It has ${columns} columns and ${rows} rows.`,
      )
    const signal = combineAbortSignals(combineAbortSignals(stop.signal, file.signal), own)
    throwIfAborted(signal)
    if (passes?.fits === false) throw passes.refusal
    const place = tileArea(picture, tileSize, x, y)
    file.beginRead()
    level.active++
    const tile = await read(level, place, signal)
      .catch((error: unknown) => {
        if (signal.aborted || !isLimit(error)) throw error
        letGo()
        return read(level, place, signal)
      })
      .catch((error: unknown) => {
        // The objects of a level can turn out larger than expected.
        throw !signal.aborted && isLimit(error) && passes ? passes.refusal : error
      })
      .finally(() => level.active--)
    const { width, height } = place
    const samples = blankTile(outputShape(step.image), place)
    copySamples(tile, samples)
    const [low = 0, high = 1] = displayed
    return {
      width,
      height,
      rgba: toRgba(paint(samples, displayed), shownChannels(step)),
      ...(ranged ? { range: blackAndWhite(step, low, high) } : {}),
      pixels: () => samplesOf(step, samples, area),
    }
  }

  let closing: Promise<void> | undefined
  const close = () => {
    closing ??= (async () => {
      signal?.removeEventListener('abort', leave)
      stop.abort(invalidInput('This view is closed.'))
      await Promise.allSettled(running)
      for (const { reader } of levels) reader.close()
      await sources.release()
      await end()
    })()
    return closing
  }
  // A later `close()` still reports a file that could not be removed.
  const leave = () => void close().catch(() => {})
  signal?.addEventListener('abort', leave)
  if (signal?.aborted) {
    await close()
    signal.throwIfAborted()
  }

  const pixelSize = pixelSizeOf(result)
  const warnings = () => [...new Set(levels.flatMap(({ step }) => foundOnceRead(step)))]
  const { width, height } = result.image
  const notes = [
    ...new Set(levels.flatMap(({ step }) => step.notes)),
    ...(result.window ? [result.window.text] : []),
    ...more,
  ]
  if (sources.memoryBytes() > largeCopies)
    notes.push(
      `Smaller copies of this image take ${Math.ceil(sources.memoryBytes() / 2 ** 20)} MiB of memory. Set "store" to "disk" to keep them in a temporary file.`,
    )
  return Object.freeze({
    width,
    height,
    tileSize,
    kind,
    ...placeOf(result),
    ...(pixelSize ? { pixelSize } : {}),
    levels: Object.freeze(levels.map(({ facts }) => facts)),
    get warnings() {
      return warnings()
    },
    get notes() {
      return Object.freeze([...notesOf(notes), ...warnings()])
    },
    async tile(at: TileRequest) {
      const made = draw(at)
      running.add(made)
      try {
        return await made
      } finally {
        running.delete(made)
      }
    },
    close,
  })
}
