import { cancellable } from '../abort.ts'
import { connector } from '../blocks/connect.ts'
import { checkKeys } from '../blocks/definitions.ts'
import { checkedOpen, inputOf, type OpenOptions } from '../blocks/entry.ts'
import { northFirst } from '../blocks/shared/turn.ts'
import { count } from '../blocks/shared/words.ts'
import { planeChoice, usesCodec } from '../blocks/source.ts'
import { notesOf, type Range, type Step } from '../blocks/step.ts'
import { checkedBackground } from '../canvas-color.ts'
import type { Area, ImageKind } from '../engine/types.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { timeUnit } from '../inspect/describe.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { photoGeometry } from '../inspect/geometry.ts'
import { choices } from '../picture.ts'
import type { CropOptions } from '../pipeline.ts'
import { type Arrangement, arrange } from './arrange.ts'
import { drawPieces } from './draw.ts'
import {
  chooseBackground,
  encodeShown,
  type Flat,
  flattened,
  isTransparent,
  type Span,
  spanOf,
} from './encode-shown.ts'
import {
  fits,
  largestSquare,
  type ModelSize,
  modelSize,
  type SizeOptions,
  tokensOf,
} from './model-sizes.ts'
import { OpenFile, type OpenInput } from './open-file.ts'
import { dimensions, partOf } from './part.ts'
import { decodesParts, photoPart } from './photo-part.ts'
import { placeOf } from './place.ts'
import {
  type FilePosition,
  formulas,
  fromFile,
  type Grid,
  mirrored,
  type Point,
  type PositionFormula,
  storedFormula,
  toFile,
} from './positions.ts'
import { type ReadView, type ViewSettings, viewOf } from './view.ts'

export interface OpenViewOptions
  extends SizeOptions,
    Omit<OpenOptions, 'region' | 'level' | 'cacheBytes'>,
    Pick<ViewSettings, 'store'> {
  /**
   * The values that become black and white, in the unit of the samples. Without it, a window of the
   * file is used. Other measured values, and `auto`, get one range from the whole image, and every
   * part keeps it.
   */
  readonly range?: Range | 'auto'
  /** Which value of each pixel to show, such as one band of a satellite image. Counts from 0. */
  readonly component?: number
  /** `#rrggbb` behind transparent pixels. Without it, white, black or gray, whichever shows more. */
  readonly background?: string
}

/** A picture for a model, and what it leaves out. */
export interface ViewPicture {
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png' | 'image/jpeg'
  readonly width: number
  readonly height: number
  /** What the picture costs, by the rule of the model. This is an estimate. */
  readonly tokens: number
  /**
   * The part of the file that it shows, in full-size pixels of the upright picture. It can be a
   * little larger than asked.
   */
  readonly region: Readonly<CropOptions>
  /** Pixels of the file under one pixel of the picture. Below 1 the picture is enlarged. */
  readonly scale: number
  /** What the picture shows, as sentences. */
  readonly shows: string
  /** What cannot be seen in it, as sentences. */
  readonly hidden: string
  /** The way back to pixels of the file. More than one for a long image that is cut into strips. */
  readonly position: readonly PositionFormula[]
  /**
   * The values that became black and white, as the option `range` takes them. Omitted for colors that
   * are shown as they are.
   */
  readonly range?: Range
  /** The unit of `range`, when the file names one. */
  readonly unit?: string
  /** What lies behind transparent pixels. Omitted when there are none. */
  readonly background?: string
  /** The pixel of the file under a pixel of this picture. */
  toFile(x: number, y: number): FilePosition
  /** The pixel of this picture that shows a pixel of the file, or nothing when none does. */
  fromFile(x: number, y: number): Point | undefined
}

/** All parts of an image at full size. They are made one after the other. */
export interface ViewTiles extends AsyncIterable<ViewPicture> {
  readonly count: number
  /** The estimate for all of them. */
  readonly tokens: number
  readonly regions: readonly Readonly<CropOptions>[]
}

export interface TilesOptions {
  /** Refuse to make more parts than this. Default 40. */
  readonly maxTiles?: number
}

/** An open image that a model can look at. */
export interface OpenView {
  /** Size of the upright picture in the file. */
  readonly width: number
  readonly height: number
  /** All of it, as large as the model takes. */
  readonly overview: ViewPicture
  /** What cannot be seen in the overview. Give this to the model together with it. */
  readonly hidden: string
  /** Side of the largest square that `zoom` gives at full size. */
  readonly fullSizeEdge: number
  /** What was decided about the file, as sentences. */
  readonly notes: readonly string[]
  /** A part, at full size when it fits. Positions are pixels of the file, as `toFile` gives them. */
  zoom(region: Readonly<CropOptions>): Promise<ViewPicture>
  /** Every part at full size, for a caller that cannot ask twice. It costs much more than `zoom`. */
  tiles(options?: TilesOptions): ViewTiles
  /** The pixel of the file under a pixel of the overview. */
  toFile(x: number, y: number): FilePosition
  /** The pixel of the overview that shows a pixel of the file. */
  fromFile(x: number, y: number): Point | undefined
  /** Close the file. */
  close(): Promise<void>
}

const context = { step: 0, block: 'view', images: new Map() }
const tileSize = 512
/** Neighboring parts share this many pixels, so that a word at an edge is whole in one of them. */
const overlap = 92
/**
 * Font sizes in pixels of the picture. From 6 pixels on, two models read nearly every word in our
 * tests. They still misread codes and numbers without a word about it, and stopped at 10 pixels.
 */
const readable = 6
const exact = 10

const sizeOptions = ['for', 'maxEdge', 'maxTokens'] as const
const ownOptions = [...sizeOptions, 'range', 'background', 'store'] as const
const openFields = ['reader', 'tolerantDecoding', ...choices] as const
const inputFields = ['name', 'companions', 'limits', 'signal'] as const

/** Shades that lie within this share of all of them are hard to tell apart. */
const leastSpan = 0.15

/**
 * Black and white of a type that says how bright a number is: 8 bits, or a color of any depth. A
 * gray image of more bits often holds counts that use a small part of them, so it is measured.
 */
function usualRange({ image: { kind, type }, components, ranges }: Step): Range | undefined {
  if (kind === 'mask' || kind === 'labels') return [0, 1]
  if (kind === 'color') return ranges?.[0]
  return type === 'uint8' && !components[0]?.conversion ? (ranges?.[0] ?? [0, 255]) : undefined
}

const colorOf = (component?: Step['components'][number]) =>
  /^(?:red|green|blue|alpha)$/u.exec(component?.kind ?? '')?.[0]

/** The picture that the caller chose, such as `, page 5` or `, "dataset" 1`. */
function choiceOf(options: OpenViewOptions, { components: [first] }: Step) {
  const { page, dataset, frame, channel, component, axes, at = {} } = options
  const color = colorOf(first)
  const chosen = {
    page,
    dataset,
    frame,
    channel,
    ...at,
    component: component === undefined || !color ? component : `${component} (${color})`,
    axes: axes?.join(' and '),
  }
  return Object.entries(chosen)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => (name === 'page' ? `, page ${value}` : `, "${name}" ${value}`))
    .join('')
}

/** What the file holds next to this picture. */
function othersOf(
  { advice = [], components, image: { kind } }: Step,
  { component }: OpenViewOptions,
): readonly string[] {
  const texts = advice.map(({ text }) => text)
  const color = colorOf(components[0])
  if (component !== undefined && color)
    return [...texts, `Only the ${color} values are shown, drawn as gray.`]
  const values = components.filter((item) => item.kind !== 'alpha').length
  if (kind !== 'values' || values < 2) return texts
  return [
    ...texts,
    `Each pixel has ${values} values, and none was chosen. This is number 0. Choose one with "component", from 0 to ${values - 1}.`,
  ]
}

/** What a view is told about the range. Colors can have a range for each channel in the file. */
function naturalRange(step: Step): ViewSettings['range'] {
  if (step.window) return undefined
  const usual = usualRange(step)
  return usual && step.ranges ? undefined : (usual ?? 'auto')
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null
const isLimit = (error: unknown) => error instanceof ImageError && error.code === 'LIMIT_EXCEEDED'
const times = (value: number) => String(Number(value.toPrecision(3)))

/** Take in whole pixels of a level, so that a part can be read from it. */
function widened({ x, y, width, height }: Area, step: number, grid: Grid): Area {
  const left = Math.floor(x / step) * step
  const top = Math.floor(y / step) * step
  return {
    x: left,
    y: top,
    width: Math.min(grid.width, Math.ceil((x + width) / step) * step) - left,
    height: Math.min(grid.height, Math.ceil((y + height) / step) * step) - top,
  }
}

/** Parts along one side share a few pixels. */
function partsAlong(length: number, part: number) {
  if (part >= length) return 1
  const shared = Math.min(overlap, part >> 2)
  return Math.ceil((length - shared) / (part - shared))
}

function starts(length: number, part: number, count: number) {
  if (count === 1) return [0]
  return Array.from({ length: count }, (_, i) => Math.round((i * (length - part)) / (count - 1)))
}

/** Count parts before allocating their rectangles. A large slide can have millions. */
function fullSizeParts({ width, height }: Grid, size: ModelSize, maxTiles: number) {
  let best: { across: number; down: number; width: number; height: number } | undefined
  for (let side = size.square; side < size.maxEdge + size.square; side += size.square) {
    const w = Math.min(width, side, size.maxEdge)
    const rows = Math.floor(size.maxTokens / size.each / Math.ceil(w / size.square))
    const h = Math.min(height, rows * size.square, size.maxEdge)
    if (!h || !fits(w, h, size)) continue
    const across = partsAlong(width, w)
    const down = partsAlong(height, h)
    if (!best || across * down < best.across * best.down)
      best = { width: w, height: h, across, down }
  }
  if (!best) throw invalidInput('Raise "maxTokens". No part fits into it.')
  const { across, down, width: w, height: h } = best
  const total = across * down
  const picture = arrange({ x: 0, y: 0, width: w, height: h }, size)
  const tokens = total * tokensOf(picture.width, picture.height, size)
  if (total > maxTiles)
    throw limitExceeded(
      `All of this image at full size is ${count(total)} parts, about ${count(tokens)} tokens. The limit is ${maxTiles}. Use "zoom" for the parts that matter, or raise "maxTiles".`,
    )
  const columns = starts(width, w, across)
  const regions = starts(height, h, down).flatMap((y) =>
    columns.map((x) => ({ x, y, width: w, height: h })),
  )
  return { regions, tokens }
}

function rangeOption(range: OpenViewOptions['range']) {
  if (range === undefined || range === 'auto') return range
  const [low, high] = Array.isArray(range) && range.length === 2 ? range : []
  if (!Number.isFinite(low) || !Number.isFinite(high) || low === high)
    throw invalidInput('Set "range" to two different numbers, such as [0, 4095], or to "auto".')
  return range
}

/**
 * An open file that gives pictures. With `keep`, the smaller copies stay in memory and each picture
 * is quick. Without it only what one picture needs is read, for a command that runs once.
 */
export class Viewer {
  readonly grid: Grid
  readonly size: ModelSize
  readonly #notes: readonly string[]
  get warnings() {
    return [...this.#warnings]
  }
  get notes() {
    return [...this.#notes, ...this.warnings]
  }
  readonly #axes: Step['layout']['axes']
  notesAt(part: Area) {
    const notes = this.notes
    if (part.width === 1 && part.height === 1) {
      for (const [i, axis] of this.#axes.entries()) {
        const unit = timeUnit(axis.unit)
        if (!unit) continue
        const index = i === 0 ? part.x : part.y
        const c = axis.coordinates
        const time =
          c.type === 'linear'
            ? c.origin + c.step * index
            : c.type === 'lookup'
              ? c.values[index]
              : undefined
        if (Number.isFinite(time)) notes.push(`The time is ${time} ${unit}.`)
      }
    }
    return notes
  }
  #state: OpenFile | { reason: unknown } | { message: string }
  #closing: Promise<void> | undefined
  get #file() {
    if ('reason' in this.#state) throw this.#state.reason
    if ('message' in this.#state) throw invalidInput(this.#state.message)
    return this.#state
  }
  readonly #platform: FormatPlatform
  readonly #name: string
  /** What was chosen in the file, for the text about a picture. */
  readonly #choice: string
  readonly #store: ViewSettings['store']
  /** Other images and values of the file that nobody asked for. */
  readonly #others: readonly string[]
  /** Black and white of the type. Omitted for values that get a range from the whole image. */
  readonly #usual: Range | undefined
  /** The window of the file, when it is used. */
  readonly #window: Step['window']
  /** How a view gets its range when none was measured or given. */
  readonly #natural: ViewSettings['range']
  readonly #warnings = new Set<string>()
  /** Set when the decoder gives any part of the image at the size of a picture. */
  readonly #photo: boolean
  readonly #kind: ImageKind
  #whole: ReadView | undefined
  #range: Range | undefined
  /** Set until it is known whether the usual range shows anything. */
  #unsure: boolean
  #background: string | undefined

  private constructor(
    file: OpenFile,
    platform: FormatPlatform,
    step: Step,
    grid: Grid,
    whole: ReadView | undefined,
    notes: readonly string[],
    options: OpenViewOptions,
  ) {
    const { name = 'the file', store, background } = options
    this.#axes = step.layout.axes
    this.#state = file
    this.#platform = platform
    this.grid = grid
    this.size = modelSize(options)
    this.#notes = notes
    this.#name = name
    this.#store = store
    this.#choice = choiceOf(options, step)
    this.#others = othersOf(step, options)
    this.#kind = step.image.kind
    const { range } = options
    this.#window = range ? undefined : step.window
    this.#usual = range === 'auto' ? undefined : (this.#window?.range ?? usualRange(step))
    this.#natural = range === 'auto' ? range : naturalRange(step)
    this.#photo = decodesParts(step)
    this.#whole = whole
    this.#range = range === 'auto' ? undefined : range
    this.#unsure = !range && !this.#window && !!this.#usual && this.#kind === 'values'
    this.#background = background
  }

  static async open(
    input: Omit<OpenInput, 'select'>,
    options: OpenViewOptions = {},
    keep = true,
  ): Promise<Viewer> {
    if (!isObject(options)) throw invalidInput('Pass the options as an object.')
    checkKeys(options, [...new Set([...ownOptions, ...openFields, ...inputFields])], 'view option')
    const { store, background } = options
    // Wrong options fail before the file is read.
    modelSize(options)
    const range = rangeOption(options.range)
    if (background !== undefined) checkedBackground(background)
    if (store !== undefined && store !== 'memory' && store !== 'disk')
      throw invalidInput('Set "store" to "memory" or "disk".')
    const own = new Set<string>([...ownOptions, ...inputFields])
    const open = Object.fromEntries(Object.entries(options).filter(([key]) => !own.has(key)))
    const { file: named, run } = inputOf(options)
    const select = { ...checkedOpen(open), ...named, ...run }
    const file = await OpenFile.open({ ...input, select, colors: !range })
    try {
      const step = await connector(file.sources, file.main)({ steps: [] })
      const session = await file.sources.session(file.main)
      const photo = usesCodec(session, planeChoice(file.main.select).select)
      const { orientation = 1 } = photo?.metadata ?? {}
      const { area, flipX, flipY } = placeOf(northFirst(context, step))
      const grid: Grid = {
        width: area.width,
        height: area.height,
        ...(flipX ? { flipX } : {}),
        ...(flipY ? { flipY } : {}),
        ...(photo && orientation > 1 ? { geometry: photoGeometry(photo.metadata) } : {}),
      }
      const notes = notesOf(step.notes)
      let whole: ReadView | undefined
      const settings: ViewSettings = {
        tileSize,
        store,
        range: range ?? naturalRange(step),
      }
      if (keep)
        whole = await viewOf(file, { steps: [] }, settings).catch((error) => {
          if (!isLimit(error) || store === 'disk') throw error
          notes.push(
            'Smaller copies of this image do not fit in memory, so every picture reads the file again. Set "store" to "disk" to keep them in a temporary file.',
          )
          return undefined
        })
      return new Viewer(file, await input.platform(), step, grid, whole, notes, options)
    } catch (error) {
      await file.close()
      throw error
    }
  }

  /** The range of a measured image, from the same smaller copy that a view of all of it uses. */
  async #findRange() {
    const settings = { tileSize, scale: Number.POSITIVE_INFINITY, range: 'auto' as const }
    const view = await viewOf(this.#file, { steps: [] }, settings)
    try {
      this.#learn(await view.tile({ level: view.levels.length - 1, x: 0, y: 0 }))
    } finally {
      await view.close()
    }
  }

  /** Every later picture has the range of the first one. */
  #learn({ range }: { readonly range?: Range }) {
    if (range) this.#range ??= [Math.min(...range), Math.max(...range)]
  }

  /**
   * What to draw a picture from: a view, the place of its first pixel in the image, and the pieces
   * that it has. Without a view of the whole image, only what this picture needs is read.
   */
  async #source(area: Area, plan: Arrangement) {
    const { grid } = this
    if (this.#whole) return { view: this.#whole, origin: { x: 0, y: 0 }, plan, async close() {} }
    const all = area.width === grid.width && area.height === grid.height
    const open = all ? {} : { open: { region: mirrored(grid, area) } }
    const [piece, ...more] = plan.pieces
    const measured = !this.#usual && !this.#range
    if (this.#photo && !measured && piece && !more.length) {
      const { width, height } = plan.scale < 1 ? area : plan
      const steps = [photoPart({ width, height })]
      const settings = { tileSize, range: this.#range ?? this.#natural, scale: 1 }
      const view = await viewOf(this.#file, { steps, ...open }, settings)
      const pieces = [{ area: { x: 0, y: 0, width, height }, at: piece.at }]
      const drawn = { ...plan, pieces, scale: Math.min(1, plan.scale) }
      return { view, origin: { x: 0, y: 0 }, plan: drawn, close: () => view.close() }
    }
    if (!all && measured) await this.#findRange()
    const range = this.#range ?? this.#natural
    const settings = { tileSize, store: this.#store, range, scale: plan.scale }
    const view = await viewOf(this.#file, { steps: [], ...open }, settings)
    return { view, origin: area, plan, close: () => view.close() }
  }

  async #draw(area: Area, plan: Arrangement) {
    const source = await this.#source(area, plan)
    try {
      const { view, origin } = source
      const { rgba, tile, holes } = await drawPieces(view, origin, source.plan, this.#platform)
      if (tile && !this.#usual) this.#learn(tile)
      const transparent = isTransparent(rgba)
      // Every later picture has the background of the first one.
      if (transparent) this.#background ??= chooseBackground(rgba)
      const background = this.#background ?? '#ffffff'
      return {
        tile,
        holes,
        flat: flattened(rgba, background),
        background: transparent ? background : undefined,
      }
    } finally {
      for (const note of source.view.warnings) this.#warnings.add(note)
      await source.close()
    }
  }

  /**
   * Small numbers in a file of bytes, such as the classes of a mask, are all black in the usual
   * range. When that holds for the whole image, it gets a measured range.
   */
  async #spread() {
    await this.#findRange()
    const [low = 0, high = 0] = this.#range ?? []
    const [black, white] = this.#usual ?? [0, 1]
    if (high - low >= leastSpan * (white - black)) this.#range = undefined
    const old = this.#whole
    if (!this.#range || !old) return !!this.#range
    const settings = { tileSize, store: this.#store, range: this.#range }
    // The new view takes the copies of the old one, which must still be there.
    this.#whole = await viewOf(this.#file, { steps: [] }, settings)
    await old.close()
    return true
  }

  /** A picture of a part, or of all of the image. The format depends on the pixels without `format`. */
  async picture(region?: Readonly<CropOptions>, format?: 'png' | 'jpeg'): Promise<ViewPicture> {
    this.#file.main.select.signal?.throwIfAborted()
    const { grid, size } = this
    const { width, height } = grid
    const wanted = region !== undefined ? partOf(region, grid) : { x: 0, y: 0, width, height }
    let area = mirrored(grid, wanted)
    let plan = arrange(area, size)
    if (plan.scale > 1) {
      const step = 2 ** Math.floor(Math.log2(plan.scale))
      area = widened(area, step, grid)
      plan = arrange(area, size, step)
    }
    let drawn = await this.#draw(area, plan)
    let seen = spanOf(drawn.flat)
    if (this.#unsure && seen.most - seen.least < 255 * leastSpan && (await this.#spread())) {
      drawn = await this.#draw(area, plan)
      seen = spanOf(drawn.flat)
    }
    // A part that is dark says nothing about the whole image, and the overview does.
    if (!region || this.#range) this.#unsure = false
    const { tile, holes, flat, background } = drawn
    const { bytes, mimeType } = await encodeShown(flat, plan, this.#platform, format)
    this.#file.main.select.signal?.throwIfAborted()
    const [black, white] = ((this.#range ?? this.#window) && tile?.range) ?? []
    const unit = tile?.range && tile.pixels().components[0]?.unit
    const range: Range | undefined =
      black === undefined || white === undefined ? undefined : [black, white]
    const { pieces, scale } = plan
    return Object.freeze({
      bytes,
      mimeType,
      width: plan.width,
      height: plan.height,
      tokens: tokensOf(plan.width, plan.height, size),
      region: Object.freeze(mirrored(grid, area)),
      scale,
      shows: [this.#shows(mirrored(grid, area), plan, background), ...this.warnings].join(' '),
      hidden: this.#hidden(area, plan, range, unit, seen, holes),
      position: formulas(grid, pieces),
      ...(range ? { range } : {}),
      ...(range && unit ? { unit } : {}),
      ...(background ? { background } : {}),
      toFile: (x: number, y: number) => toFile(grid, pieces, x, y),
      fromFile: (x: number, y: number) => fromFile(grid, pieces, x, y),
    })
  }

  /** The colors of a part at full size on white, for a comparison with a later version. */
  async colors(region: Readonly<CropOptions>): Promise<Flat> {
    const area = mirrored(this.grid, partOf(region, this.grid))
    const { width, height } = area
    const pieces = [{ area, at: { x: 0, y: 0, width, height } }]
    const source = await this.#source(area, { width, height, pieces, scale: 1 })
    try {
      const { view, origin, plan } = source
      const { rgba, tile } = await drawPieces(view, origin, plan, this.#platform)
      if (tile && !this.#usual) this.#learn(tile)
      return flattened(rgba, '#ffffff')
    } finally {
      for (const note of source.view.warnings) this.#warnings.add(note)
      await source.close()
    }
  }

  #shows(area: Area, { pieces, scale }: Arrangement, background: string | undefined) {
    const { grid } = this
    const name = this.#name + this.#choice
    const all = area.width === grid.width && area.height === grid.height
    const what = all
      ? `All of ${name}, ${dimensions(grid)}`
      : `x ${area.x} to ${area.x + area.width} and y ${area.y} to ${area.y + area.height} of ${name}, which has ${dimensions(grid)}`
    const size =
      scale > 1
        ? `made ${times(scale)} times smaller`
        : scale < 1
          ? `enlarged ${times(1 / scale)} times`
          : 'at full size'
    const wide = area.width > area.height
    const strips =
      pieces.length > 1
        ? ` It is long, so it is cut into ${pieces.length} strips. Read them from ${wide ? 'top to bottom' : 'left to right'}.`
        : ''
    const north = grid.flipY ? ' North is at the top, so y of the file runs upwards.' : ''
    const turned = grid.geometry
      ? ` The photo is upright, as its EXIF orientation ${grid.geometry.orientation} says.`
      : ''
    const clear = background ? ` Transparent parts are ${background} here.` : ''
    return `${what}, ${size}.${strips}${north}${turned}${clear}`
  }

  /** Say so when a picture has one color or is dark, because then it shows less than the file holds. */
  #dark({ high, uniform }: Span) {
    if (this.#window && (uniform || high < 255 * leastSpan))
      return ` ${uniform ? 'This picture has one color' : 'It is dark'} with the window of the file. Set "range" to "auto" to measure the values.`
    if (uniform) return ' This picture has one color.'
    if (this.#range || high >= 255 * leastSpan) return ''
    const [black, white] = this.#usual ?? [0, 255]
    const top = Number((black + (high / 255) * (white - black)).toPrecision(3))
    const range = `[${black}, ${Math.max(top, black + (white - black) / 255)}]`
    return ` It is dark: 99% of the values are at most ${top} of ${white}. Set "range" to ${range} to see more in the dark parts.`
  }

  #hidden(
    area: Area,
    { scale }: Arrangement,
    range: Range | undefined,
    unit: string | undefined,
    seen: Span,
    holes: boolean,
  ) {
    const { grid } = this
    const all = area.width === grid.width && area.height === grid.height
    const small =
      scale > 1
        ? `Letters smaller than about ${count(Math.ceil(readable * scale))} pixels of the file are not readable here, and other small marks can be missing. Codes and numbers below about ${count(Math.ceil(exact * scale))} pixels are easily misread. Zoom to see them.`
        : !all
          ? 'Nothing in this part. Every pixel of it is shown.'
          : this.#choice || this.#others.length
            ? 'Nothing in this picture. Every pixel of it is shown.'
            : 'Nothing. Every pixel of the file is shown.'
    const [black, white] = range ?? [0, 0]
    const value = (number: number) => `${number}${unit ? ` ${unit}` : ''}`
    const [below, above] = black < white ? ['black', 'white'] : ['white', 'black']
    const cut = range
      ? ` All values up to ${value(Math.min(black, white))} are ${below}, and all from ${value(Math.max(black, white))} are ${above}.`
      : ''
    const window = this.#window ? ` ${this.#window.text}` : ''
    const missing = holes ? ' Samples that are missing in the file are black too.' : ''
    return [
      (this.#warnings.size && scale <= 1 ? '' : small) + cut + window + missing + this.#dark(seen),
      ...this.warnings,
      ...this.#others,
    ]
      .join(' ')
      .trimStart()
  }

  /** All parts at full size. */
  tiles({ maxTiles = 40 }: TilesOptions = {}): ViewTiles {
    this.#file.main.select.signal?.throwIfAborted()
    const { grid, size } = this
    if (!Number.isSafeInteger(maxTiles) || maxTiles < 1)
      throw invalidInput('Set "maxTiles" to a whole number above 0.')
    const { regions, tokens } = fullSizeParts(grid, size, maxTiles)
    const pictures = async function* (viewer: Viewer) {
      for (const region of regions) yield await viewer.picture(region)
    }
    return {
      count: regions.length,
      tokens,
      regions,
      [Symbol.asyncIterator]: () => pictures(this),
    }
  }

  get fullSizeEdge() {
    return largestSquare(this.size)
  }

  /** The range that later pictures keep, for a caller that opens the file again. */
  get range() {
    return this.#range
  }

  /** Where a pixel lies in the stored rows of a photo that is turned. */
  get stored() {
    return storedFormula(this.grid)
  }

  close() {
    this.#closing ??= this.#release()
    return this.#closing
  }

  async #release() {
    const file = this.#file
    try {
      await this.#whole?.close()
    } finally {
      this.#whole = undefined
      const signal = file.main.select.signal
      // The stack of file.closed can keep the OpenFile and its input alive.
      this.#state = signal?.aborted ? { reason: signal.reason } : { message: file.closed.message }
      await file.close()
    }
  }
}

/** Open an image, and make the first picture of it. */
export const openViewOf = (
  input: Omit<OpenInput, 'select'>,
  options?: OpenViewOptions,
): Promise<OpenView> => cancellable(openAndLook(input, options), options?.signal)

async function openAndLook(
  input: Omit<OpenInput, 'select'>,
  options?: OpenViewOptions,
): Promise<OpenView> {
  const viewer = await Viewer.open(input, options)
  try {
    const overview = await viewer.picture()
    const { grid, fullSizeEdge } = viewer
    const signal = options?.signal
    signal?.throwIfAborted()
    const cancel = () => void viewer.close().catch(() => {})
    signal?.addEventListener('abort', cancel, { once: true })
    return Object.freeze({
      width: grid.width,
      height: grid.height,
      overview,
      hidden: overview.hidden,
      fullSizeEdge,
      get notes() {
        return viewer.notes
      },
      zoom: async (region: Readonly<CropOptions>) => {
        if (region === undefined)
          throw invalidInput('Zoom needs { x, y, width, height } in pixels of the file.')
        return cancellable(viewer.picture(region), signal)
      },
      tiles: (options?: TilesOptions) => viewer.tiles(options),
      toFile: overview.toFile,
      fromFile: overview.fromFile,
      close() {
        signal?.removeEventListener('abort', cancel)
        return viewer.close()
      },
    })
  } catch (error) {
    await viewer.close()
    throw error
  }
}
