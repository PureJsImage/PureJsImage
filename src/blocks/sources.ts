import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { SessionInput } from '../inspect/inspect.ts'
import { InspectionError, type Session, withInput } from '../inspect/inspect.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { ImageInput } from '../source.ts'
import type { ProgramStep } from './check.ts'
import { OpenChoiceError, openChoice } from './choice.ts'
import { connect as pickOne } from './component/kernel.ts'
import type { Inside } from './definitions.ts'
import type { LoadStep } from './kernels.ts'
import type { OtherOpen } from './other.ts'
import { connect as cutRegion } from './region/kernel.ts'
import {
  type Decoded,
  openContext,
  openSource,
  type PhotoDecode,
  planeChoice,
  type Source,
  type SourceOptions,
} from './source.ts'
import { eachPlane, failureAt, type Step } from './step.ts'

/** What is needed to open an input again. A chain keeps this and never keeps a file open. */
export interface Input {
  resolve(
    options: SelectionOptions,
  ): Promise<{ input: ImageInput | SessionInput; options: InspectionOptions }>
  platform(): Promise<FormatPlatform>
}

/** A file that a caller supplies. One `resolve` stands for one file, however often it is named. */
export interface FileInput {
  readonly resolve: Input['resolve']
  /** The file is open already, and the caller closes it. */
  readonly session?: Session
  /** How to open it, such as its name and companions. Limits and signals come from the run. */
  readonly select?: SourceOptions
}
/** Files by the name that `open.file` uses. */
export type Inputs = ReadonlyMap<string, FileInput>

/** The image that a program starts from. */
export interface Opening {
  readonly file: FileInput
  readonly select: SourceOptions
}

/** Fields that choose a position on an axis, and names of that axis in `at`. */
const shorthands = { channel: /^c(?:hannel)?$/iu, frame: /^(?:t|time|frame|page)$/iu } as const

/** Change only the fields that a program names. In `at`, only the axes that it names. */
function changed(select: SourceOptions, open: OtherOpen): SourceOptions {
  const { at = {}, channel, frame, ...rest } = select
  const kept = { channel, frame }
  const axes = new Map(Object.entries(at))
  for (const field of ['channel', 'frame'] as const) {
    const named = (axis: string) => shorthands[field].test(axis)
    if (Object.keys(open.at ?? {}).some(named)) kept[field] = undefined
    if (open[field] !== undefined)
      for (const axis of [...axes.keys()]) if (named(axis)) axes.delete(axis)
  }
  const all = { ...Object.fromEntries(axes), ...open.at }
  return {
    ...rest,
    ...(kept.channel === undefined ? {} : { channel: kept.channel }),
    ...(kept.frame === undefined ? {} : { frame: kept.frame }),
    ...open,
    ...(Object.keys(all).length ? { at: all } : {}),
  }
}

/**
 * What the steps of a second image start from. Fields that it does not name stay as they are. With
 * a file, nothing stays. The file `source` is the input of the whole run.
 */
export function openingOf(
  opening: Opening,
  { file: name, ...open }: OtherOpen = {},
  inputs: Inputs = new Map(),
  main = opening,
): Opening {
  if (name === undefined) return { file: opening.file, select: changed(opening.select, open) }
  const file = name === 'source' ? main.file : inputs.get(name)
  if (!file)
    throw invalidInput(
      `There is no input named "${name}". Supply the file in "inputs". ${inputs.size ? `Supplied: ${[...inputs.keys()].join(', ')}.` : 'Only "source", the input of the run, is known.'}`,
    )
  const { limits, signal } = opening.select
  return {
    file,
    select: {
      ...file.select,
      ...open,
      ...(limits ? { limits } : {}),
      ...(signal ? { signal } : {}),
    },
  }
}

const ids = new WeakMap<FileInput['resolve'], number>()
let known = 0
/** Numbers in place of files, so that a key never stands for two of them. */
function idOf({ resolve }: FileInput) {
  const id = ids.get(resolve) ?? ++known
  ids.set(resolve, id)
  return id
}
/** The text of an opening. A region is a step of its own, so it is left out. */
export function keyOf({ file, select }: Opening) {
  const { region: _region, limits: _limits, signal: _signal, companions: _, ...rest } = select
  return `${idOf(file)} ${JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)))}`
}

export interface Request {
  readonly steps: readonly ProgramStep[]
  readonly inputs?: Inputs
  /** What this program reads, in place of the selection that all programs share. */
  readonly open?: SourceOptions
}

/** The opening of one program. */
export const firstOf = (main: Opening, { open }: Request): Opening =>
  open ? { file: main.file, select: { ...main.select, ...open } } : main

export interface Needed {
  readonly opening: Opening
  readonly inside?: Inside
}

/** Every image that some programs start from, by its key. */
export function neededBy(main: Opening, requests: readonly Request[]): ReadonlyMap<string, Needed> {
  const needed = new Map<string, Needed>()
  if (!requests.length) needed.set(keyOf(main), { opening: main })
  for (const request of requests) {
    const opening = firstOf(main, request)
    needed.set(keyOf(opening), { opening })
  }
  const visit = (opening: Opening, { steps, inputs }: Request, inside?: Inside) => {
    for (const [index, { block, others = [] }] of steps.entries())
      for (const { id, image } of others) {
        if (typeof image === 'string') continue
        const place = { step: index + 1, block, parameter: id, ...(inside ? { inside } : {}) }
        let next: Opening
        try {
          next = openingOf(opening, image.open, inputs, main)
        } catch {
          // The program that names it reports this. The others run.
          continue
        }
        const key = keyOf(next)
        if (!needed.has(key)) needed.set(key, { opening: next, inside: place })
        visit(next, { steps: image.steps, ...(inputs ? { inputs } : {}) }, place)
      }
  }
  for (const request of requests) visit(firstOf(main, request), request)
  return needed
}

/** The part of the text of an opening that decides how its file is opened. */
export const sessionKey = ({ file, select }: Opening) => `${idOf(file)} ${select.reader ?? ''}`

/** The open images of one run. */
export interface Sources {
  /** The loops of a step, from what this app has. */
  readonly load: LoadStep
  /** The first step of a program. `band` is the part of a turned photo that is in memory at once. */
  start(opening: Opening, band: number): Step
  /**
   * All of an image without its region, from the smallest level with enough pixels for a picture of
   * this size. Nothing when that is still a very large image.
   */
  overview(opening: Opening, side: number, band: number): Promise<Step | undefined>
  /** True when a smaller band needs less memory. */
  readonly turned: boolean
  /** Working memory for all images together, without the part that readers keep. */
  readonly workingBytes: number
  /** The part that readers keep. */
  readonly readerBytes: number
  /** What was decoded since the start. Omitted when a reader does not say how a file is stored. */
  decoded(): Decoded | undefined
  /** Bytes read after the headers. */
  bytesRead(): number
}

/** Pixels of a level that are read only to show where a region lies. */
const mostOverview = 64_000_000

/** The bytes of a file, and what finds its reader. */
export const inputOf = ({ file, select }: Opening, platform: Input['platform']) =>
  Promise.all([
    file.resolve(planeChoice(select).select),
    platform().then(({ formats }) => formats.discover()),
  ])

/** Open the files one inside the other. One that fails is kept as its error. */
async function withSessions<T>(
  main: Opening,
  files: readonly (readonly [key: string, opening: Opening])[],
  sessions: Map<string, Session | { readonly error: unknown }>,
  platform: Input['platform'],
  work: () => Promise<T>,
): Promise<T> {
  const [first, ...rest] = files
  if (!first) return work()
  const [key, { file, select }] = first
  // Another reader opens the first file again.
  if (file.session && !(sessions.size && file.resolve === main.file.resolve)) {
    sessions.set(key, file.session)
    return withSessions(main, rest, sessions, platform, work)
  }
  let open = false
  try {
    const [input, discover] = await inputOf({ file, select }, platform)
    const execute = (session: Session) => {
      open = true
      sessions.set(key, session)
      return withSessions(main, rest, sessions, platform, work)
    }
    return await withInput(input.input, input.options, execute, discover)
  } catch (error) {
    // The first file is the input of every program.
    if (open || !sessions.size) throw error
    throwIfAborted(select.signal)
    sessions.set(key, { error })
    return withSessions(main, rest, sessions, platform, work)
  }
}

/** Name the plane of the main image `source`. Other planes have their file and choice as a name. */
function namer(main: FileInput) {
  let first: string | undefined
  return (file: FileInput) => (plane: string) => {
    if (file.resolve !== main.resolve) return `source ${idOf(file)} ${plane}`
    first ??= plane
    return plane === first ? 'source' : `source ${plane}`
  }
}

/** What an opening keeps of an image: one component, a region, or both. */
export function partOf(step: Step, { region, component }: SourceOptions): Step {
  if (!region && component === undefined) return step
  return eachPlane(step, (whole) => {
    const context = openContext()
    const one = component === undefined ? whole : pickOne(whole, { index: component }, context)
    if (!region) return one
    const { x, y, width, height } = region
    return cutRegion(one, { x, y, width, height }, context)
  })
}

/** Open images, by the opening that names them. The first one is the main image. */
export class SourceSet implements Sources {
  readonly #main: Opening
  readonly #platform: Input['platform']
  readonly #sessionOf: (opening: Opening) => Session | Promise<Session>
  readonly #nameOf: ReturnType<typeof namer>
  readonly #opened = new Map<string, Source | { readonly error: unknown }>()
  /** Two choices can name the same plane. They share one decoder. */
  readonly #byPixels = new Map<string, Source>()
  readonly #sessions = new Set<Session>()
  /** What was decoded before the start, by the counter that goes on. */
  readonly #before = new Map<Decoded | undefined, Decoded>()
  readonly #overviews = new Map<string, Promise<Step | undefined>>()
  /** Smaller levels that only a picture reads. */
  readonly #smaller: Source[] = []
  #count = 1
  #last: Promise<unknown> = Promise.resolve()

  constructor(
    main: Opening,
    platform: Input['platform'],
    sessionOf: (opening: Opening) => Session | Promise<Session>,
  ) {
    this.#main = main
    this.#platform = platform
    this.#sessionOf = sessionOf
    this.#nameOf = namer(main.file)
  }

  readonly load: LoadStep = async (block) => (await this.#platform()).steps(block)

  /**
   * Open the images that are not open yet. A second image that cannot be opened fails only the
   * programs that name it.
   */
  open(needed: ReadonlyMap<string, Needed>): Promise<void> {
    const work = this.#last.then(async () => {
      this.#count = Math.max(this.#count, needed.size)
      for (const [key, item] of needed) {
        const known = this.#opened.get(key)
        // A file that was not there can be there the next time.
        if (!known || 'error' in known) await this.#openOne(key, item)
      }
    })
    this.#last = work.catch(() => {})
    return work
  }

  async #openOne(key: string, { opening, inside }: Needed): Promise<void> {
    let session: Session | undefined
    try {
      session = await this.#sessionOf(opening)
      const source = await this.another(opening, {}, inside)
      this.#sessions.add(session)
      const { image, planes } = source.step(1)
      const pixels = `${image.key} ${planes?.axes.join() ?? ''}`
      const known = this.#byPixels.get(pixels)
      if (known) await source.close()
      else this.#byPixels.set(pixels, source)
      const { counts } = source
      if (!this.#before.has(counts))
        this.#before.set(counts, { tiles: counts?.tiles ?? 0, starts: counts?.starts ?? 0 })
      this.#opened.set(key, known ?? source)
    } catch (error) {
      throwIfAborted(this.#main.select.signal)
      const choice = session && (await openChoice(session, opening.select))
      if (session && typeof choice === 'number' && session.main !== choice) {
        session.main = choice
        return this.#openOne(key, { opening, ...(inside ? { inside } : {}) })
      }
      if (inside) {
        const cause = choice instanceof OpenChoiceError ? choice : error
        this.#opened.set(key, { error: failureAt(openContext(inside), cause) })
        return
      }
      if (choice instanceof OpenChoiceError) throw choice
      throw error instanceof InspectionError ? error : failureAt(openContext(), error)
    }
  }

  session(opening: Opening): Session | Promise<Session> {
    return this.#sessionOf(opening)
  }

  /** The image with a decoder of its own, for example at another size. The caller closes it. */
  async another(opening: Opening, decode: PhotoDecode = {}, inside?: Inside): Promise<Source> {
    const { file, select } = opening
    const settings = {
      platform: this.#platform,
      file: idOf(file),
      keyOf: this.#nameOf(file),
      count: this.#count,
      ...(inside ? { inside } : {}),
    }
    return openSource(await this.#sessionOf(opening), select, settings, decode)
  }

  /** The complete image of an opening, without its region. */
  source(opening: Opening): Source {
    const source = this.#opened.get(keyOf(opening))
    if (!source) throw invalidInput('There is no source')
    if ('error' in source) throw source.error
    return source
  }

  start(opening: Opening, band: number): Step {
    return partOf(this.source(opening).step(band), opening.select)
  }

  /** Choose a stored level for a panel, allowing for the fraction shown by a crop. */
  async panel(opening: Opening, side: number, band: number) {
    const { select } = opening
    const source = this.source(opening)
    const {
      image: { width, height },
      layout,
    } = source.step(band)
    const region = select.region
    const fraction = region
      ? Math.max(region.width, region.height) /
        Math.max(width * layout.scaleX, height * layout.scaleY)
      : 1
    const level = source.levelFor?.(side / fraction)
    if (level === undefined || level === (select.level ?? 0)) return
    const smaller = { ...opening, select: { ...select, level } }
    await this.open(new Map([[keyOf(smaller), { opening: smaller }]]))
    return { level, step: this.start(smaller, band) }
  }

  async overview(opening: Opening, side: number, band: number): Promise<Step | undefined> {
    const key = `${keyOf(opening)} ${side} ${band}`
    const made = this.#overviews.get(key) ?? this.#overview(opening, side, band)
    this.#overviews.set(key, made)
    return made
  }

  async #overview({ file, select }: Opening, side: number, band: number) {
    const { region: _region, ...whole } = select
    const source = this.source({ file, select: whole })
    let step = source.step(band)
    if (step.planes) return
    const level = source.levelFor?.(side)
    if (level !== undefined && level !== (select.level ?? 0)) {
      const smaller = await this.another({ file, select: { ...whole, level } })
      this.#smaller.push(smaller)
      step = smaller.step(band)
    }
    const { width, height } = step.image
    return width * height > mostOverview ? undefined : step
  }

  get turned() {
    return [...this.#byPixels.values()].some((source) => source.turned)
  }

  get readerBytes() {
    let bytes = 0
    for (const source of this.#byPixels.values()) bytes += source.readerBytes
    return bytes
  }
  get workingBytes() {
    const [first] = this.#sessions
    return (first?.inspection.limits.maxWorkingBytes ?? 0) - this.readerBytes
  }

  bytesRead() {
    return [...this.#sessions].reduce((sum, { meter }) => sum + meter.snapshot().bytes, 0)
  }
  decoded() {
    const found = { tiles: 0, starts: 0 }
    for (const [now, before] of this.#before) {
      if (!now) return
      found.tiles += now.tiles - before.tiles
      found.starts += now.starts - before.starts
    }
    return found
  }

  async close(): Promise<void> {
    await this.#last
    for (const source of [...this.#byPixels.values(), ...this.#smaller]) await source.close()
  }
}

/**
 * Open every file that some programs need, once and together. A second file that cannot be opened
 * fails only the programs that name it.
 */
export async function withSources<T>(
  main: Opening,
  requests: readonly Request[],
  platform: Input['platform'],
  work: (sources: Sources) => Promise<T>,
): Promise<T> {
  const needed = neededBy(main, requests)
  const files = new Map<string, Opening>()
  for (const { opening } of needed.values()) {
    const key = sessionKey(opening)
    if (!files.has(key)) files.set(key, opening)
  }
  const sessions = new Map<string, Session | { readonly error: unknown }>()
  return withSessions(main, [...files], sessions, platform, async () => {
    const sources = new SourceSet(main, platform, (opening) => {
      const session = sessions.get(sessionKey(opening))
      if (!session || 'error' in session) throw session?.error
      return session
    })
    try {
      await sources.open(needed)
      return await work(sources)
    } finally {
      await sources.close()
    }
  })
}
