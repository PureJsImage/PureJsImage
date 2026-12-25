import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import type { RunInput } from '../blocks/session.ts'
import { planeChoice, type SourceOptions } from '../blocks/source.ts'
import {
  firstOf,
  type Input,
  inputOf,
  keyOf,
  type Needed,
  neededBy,
  type Opening,
  type Request,
  SourceSet,
  sessionKey,
} from '../blocks/sources.ts'
import { Engine } from '../engine/engine.ts'
import { before } from '../engine/plan.ts'
import type { Area, EngineValue } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { type Session, withInput } from '../inspect/inspect.ts'
import type { TemporaryStore } from '../runtime.ts'
import { sampleDisplay } from '../scientific/sample-display.ts'
import { type LevelOptions, type Levels, openLevels } from './levels.ts'

/** A file to open. `disk` makes temporary storage when a caller asks for it. */
export interface OpenInput extends RunInput {
  /** Resolves to nothing when temporary storage is not available. */
  readonly disk?: (bytes: number) => Promise<TemporaryStore | undefined>
  /** Show the colors of a file that stores positions in a color table. */
  readonly colors?: boolean
}

/** What to open for a picture. It shows the colors of a color table, unless the caller chose. */
async function shownColors(session: Session, options: SourceOptions) {
  const { select, all } = planeChoice(options)
  const numbers = select.stored || options.component !== undefined
  if (session.opened.kind !== 'native' || select.kind || numbers || all.length) return
  const { selectedDataset } = await import('../inspect/selection.ts')
  // Whoever opens the image next reports what is wrong with the choice.
  const dataset = await selectedDataset(session, select).catch(() => undefined)
  if (dataset && sampleDisplay.get(dataset.descriptor)?.colorTable)
    return { kind: 'color' as const }
}

/** Decoded tiles that stay for the next request, when the caller does not choose. */
export const defaultCacheBytes = 64 * 2 ** 20
/** Programs whose whole-image values stay for the next one. */
const mostHeld = 32

interface Held {
  readonly session: Session
  close(): Promise<void>
}

/** Keep a file open until `close`. */
async function hold(opening: Opening, platform: Input['platform']): Promise<Held> {
  const { file } = opening
  // Whoever opened it closes it.
  if (file.session) return { session: file.session, async close() {} }
  const [{ input, options }, discover] = await inputOf(opening, platform)
  const opened = Promise.withResolvers<Session>()
  const finished = Promise.withResolvers<void>()
  const execute = async (session: Session) => {
    opened.resolve(session)
    await finished.promise
  }
  const closed = withInput(input, options, execute, discover)
  closed.catch(opened.reject)
  return {
    session: await opened.promise,
    async close() {
      finished.resolve()
      // An earlier read can have failed. The reader of its result knows about it.
      await closed.catch(() => {})
    },
  }
}

/** The files that are open, by how they are opened. */
class Files {
  readonly #main: Opening
  readonly #platform: Input['platform']
  readonly #held = new Map<string, Promise<Held>>()
  readonly #sessions: Session[] = []

  constructor(main: Opening, platform: Input['platform']) {
    this.#main = main
    this.#platform = platform
  }
  async session(opening: Opening): Promise<Session> {
    const key = sessionKey(opening)
    const known = this.#held.get(key)
    if (known) return (await known).session
    const { file, select } = opening
    // Another reader opens the first file again.
    const again = this.#held.size && file.resolve === this.#main.file.resolve
    const { session: _session, ...closed } = file
    const held = hold(again ? { file: closed, select } : opening, this.#platform)
    this.#held.set(key, held)
    try {
      const { session } = await held
      this.#sessions.push(session)
      return session
    } catch (error) {
      // A file that was not there can be there the next time.
      this.#held.delete(key)
      throw error
    }
  }
  /** The limits on reading hold for each call, because a file can stay open for a long time. */
  beginRead() {
    for (const { meter } of this.#sessions) meter.beginExecution()
  }
  async close() {
    for (const held of this.#held.values()) await (await held.catch(() => undefined))?.close()
  }
}

interface Entry {
  readonly key: string
  readonly options: LevelOptions & { readonly largest: number }
  readonly made: Promise<Levels>
  users: number
  levels?: Levels
}

const sameArea = (a?: Area, b?: Area) =>
  a === b || (a?.x === b?.x && a?.y === b?.y && a?.width === b?.width && a?.height === b?.height)

/** A file that stays open, with one engine for everything that is read from it. */
export class OpenFile {
  readonly input: OpenInput
  /** The image that every program starts from. */
  readonly main: Opening
  readonly sources: SourceSet
  readonly engine: Engine
  /** Why nothing can be read after `close`. */
  readonly closed = invalidInput('This image was closed. Open it again.')
  readonly #files: Files
  readonly #stop: AbortController
  readonly #keep: number
  /** What readers keep, as far as it is taken from the working memory. */
  #readerBytes: number
  #levels: Entry[] = []
  #held: ReturnType<Engine['hold']>[] = []
  #closing: Promise<void> | undefined

  private constructor(
    input: OpenInput,
    main: Opening,
    files: Files,
    sources: SourceSet,
    stop: AbortController,
    keep: number,
  ) {
    this.input = input
    this.main = main
    this.sources = sources
    this.#files = files
    this.#stop = stop
    this.#readerBytes = sources.readerBytes
    const limit = sources.workingBytes
    this.#keep = Math.min(keep, Math.floor(limit / 2))
    this.engine = new Engine(limit, { keep: this.#keep })
  }

  /** `keep` is how many bytes of finished work stay between calls. */
  static async open(input: OpenInput, keep = defaultCacheBytes): Promise<OpenFile> {
    const stop = new AbortController()
    const signal = combineAbortSignals(stop.signal, input.select.signal)
    throwIfAborted(signal)
    const { resolve, session, select } = input
    const file = { resolve, ...(session ? { session } : {}) }
    const first: Opening = { file, select: { ...select, signal } }
    const files = new Files(first, input.platform)
    try {
      const opened = await files.session(first)
      const colors = input.colors && (await shownColors(opened, first.select))
      const main = colors ? { file, select: { ...first.select, ...colors } } : first
      const sources = new SourceSet(main, input.platform, (opening) => files.session(opening))
      await sources.open(neededBy(main, []))
      // A region outside the image is found here.
      sources.start(main, 1)
      return new OpenFile(input, main, files, sources, stop, keep)
    } catch (error) {
      await files.close()
      throw error
    }
  }

  /** A program without steps shows the file, so it gets the colors of a color table. */
  async pictured(program: Request): Promise<Request> {
    if (program.steps.length) return program
    const opening = firstOf(this.main, program)
    const colors = await shownColors(await this.#files.session(opening), opening.select)
    return colors ? { ...program, open: { ...program.open, ...colors } } : program
  }

  /** Open the other images that some programs name. */
  async open(requests: readonly Request[]): Promise<ReadonlyMap<string, Needed>> {
    const needed = neededBy(this.main, requests)
    await this.sources.open(needed)
    const more = this.sources.readerBytes - this.#readerBytes
    if (more > 0) {
      this.engine.memory.reserve(more)
      this.#readerBytes += more
    }
    return needed
  }

  /** Aborted when the file closes. */
  get signal() {
    return this.#stop.signal
  }

  beginRead() {
    this.#files.beginRead()
  }

  /** The image at each size, until `release`. Other callers get the same copies. */
  async levels(opening: Opening, { count, largest = 0, store = 'memory', region }: LevelOptions) {
    const key = keyOf(opening)
    let entry = this.#levels.find(
      ({ key: known, options }) =>
        known === key &&
        options.count >= count &&
        options.largest <= largest &&
        options.store === store &&
        sameArea(options.region, region),
    )
    if (!entry) {
      const options = { count, largest, store, region }
      const made: Entry = { key, options, made: openLevels(this, opening, options), users: 0 }
      this.#levels.push(made)
      entry = made
    }
    const used = entry
    used.users++
    let open = true
    const release = async () => {
      if (open) used.users--
      open = false
      await this.settle()
    }
    try {
      const levels = await used.made
      used.levels = levels
      return { ...levels, release }
    } catch (error) {
      this.#levels = this.#levels.filter((item) => item !== used)
      throw error
    }
  }

  /**
   * Keep what these results needed for the next program, such as a threshold or the objects of a
   * mask. The results themselves belong to the caller.
   */
  remember(results: readonly EngineValue[]) {
    const values = new Set<EngineValue>()
    const visit = (value: EngineValue) => {
      for (const need of before(value)) {
        if (values.has(need)) continue
        values.add(need)
        visit(need)
      }
    }
    results.forEach(visit)
    this.#held.push(this.engine.hold(values))
  }

  /** Give everything back that is only kept for later. */
  async forget() {
    for (const held of this.#held.splice(0)) held.release()
    await this.settle(0)
  }

  /** Stay within the bytes that may be kept. Copies and values go first in, first out. */
  async settle(keep = this.#keep) {
    const { memory } = this.engine
    const idle = () => this.#levels.filter(({ users }) => !users)
    const bytes = () =>
      this.#held.reduce((sum, held) => sum + held.bytes(), 0) +
      idle().reduce((sum, { levels }) => sum + (levels?.memoryBytes() ?? 0), 0)
    while (this.#held.length && (this.#held.length > mostHeld || bytes() > keep))
      this.#held.shift()?.release()
    for (const entry of idle()) {
      const { levels } = entry
      // Nobody waits for copies that are not finished.
      if (!levels || (!levels.busy() && (!levels.memoryBytes() || bytes() <= keep))) continue
      this.#levels.splice(this.#levels.indexOf(entry), 1)
      await levels.close()
    }
    memory.keep = Math.max(0, keep - bytes())
    memory.sweep()
    memory.keep = Math.max(0, this.#keep - bytes())
  }

  /** Stop everything, and close the file and every temporary file. */
  close(): Promise<void> {
    this.#closing ??= (async () => {
      this.#stop.abort(this.closed)
      await this.engine.idle()
      for (const held of this.#held.splice(0)) held.release()
      for (const { made } of this.#levels) await (await made.catch(() => undefined))?.close()
      await this.sources.close()
      await this.#files.close()
    })()
    return this.#closing
  }
}
