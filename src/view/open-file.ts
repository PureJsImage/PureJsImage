import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { stepFailure } from '../blocks/definitions.ts'
import type { Input } from '../blocks/engine.ts'
import { openSource, type Source, type SourceOptions } from '../blocks/source.ts'
import type { Step } from '../blocks/step.ts'
import { Engine } from '../engine/engine.ts'
import { before } from '../engine/plan.ts'
import type { Area, EngineValue } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { InspectionError, type Session, withInput } from '../inspect/inspect.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import type { TemporaryStore } from '../runtime.ts'
import { type LevelOptions, type Levels, openLevels } from './levels.ts'

/** A file to open. `disk` makes temporary storage when a caller asks for it. */
export interface FileInput extends Input {
  readonly select: SourceOptions
  /** Resolves to nothing when temporary storage is not available. */
  readonly disk?: (bytes: number) => Promise<TemporaryStore | undefined>
}

/** Decoded tiles that stay for the next request, when the caller does not choose. */
export const defaultCacheBytes = 64 * 2 ** 20
/** Programs whose whole-image values stay for the next one. */
const mostHeld = 32

/** Keep a file open until `close`. */
async function hold(input: FileInput, signal: AbortSignal) {
  const select = { ...input.select, signal }
  const { input: raw, options } = await input.resolve(select)
  const opened = Promise.withResolvers<Session>()
  const finished = Promise.withResolvers<void>()
  const closed = withInput(raw, options, async (session) => {
    opened.resolve(session)
    await finished.promise
  })
  closed.catch(opened.reject)
  const session = await opened.promise
  return {
    session,
    select,
    async close() {
      finished.resolve()
      // An earlier read can have failed. The reader of its result knows about it.
      await closed.catch(() => {})
    },
  }
}

interface Entry {
  readonly options: LevelOptions & { readonly largest: number }
  readonly made: Promise<Levels>
  users: number
  levels?: Levels
}

/** A file that stays open, with one engine for everything that is read from it. */
export class OpenFile {
  readonly input: FileInput
  readonly session: Session
  readonly platform: PreviewPlatform
  readonly select: SourceOptions
  readonly source: Source
  readonly engine: Engine
  /** The complete image at the chosen level, as it is shown. */
  readonly first: Step
  /** Why nothing can be read after `close`. */
  readonly closed = invalidInput('This image was closed. Open it again.')
  readonly #stop: AbortController
  readonly #end: () => Promise<void>
  readonly #keep: number
  #levels: Entry[] = []
  #held: ReturnType<Engine['hold']>[] = []
  #closing: Promise<void> | undefined

  private constructor(
    { session, select, close }: Awaited<ReturnType<typeof hold>>,
    input: FileInput,
    platform: PreviewPlatform,
    source: Source,
    stop: AbortController,
    keep: number,
  ) {
    this.input = input
    this.session = session
    this.platform = platform
    this.select = select
    this.source = source
    this.first = source.step(1)
    const limit = session.inspection.limits.maxWorkingBytes - source.readerBytes
    this.#keep = Math.min(keep, Math.floor(limit / 2))
    this.engine = new Engine(limit, { keep: this.#keep })
    this.#stop = stop
    this.#end = close
  }

  /** `keep` is how many bytes of finished work stay between calls. */
  static async open(input: FileInput, keep = defaultCacheBytes): Promise<OpenFile> {
    const stop = new AbortController()
    const signal = combineAbortSignals(stop.signal, input.select.signal)
    throwIfAborted(signal)
    const held = await hold(input, signal)
    try {
      const platform = await input.platform()
      const source = await openSource(held.session, held.select, platform).catch(
        (error: unknown) => {
          throwIfAborted(signal)
          throw error instanceof InspectionError ? error : stepFailure(0, 'open', error)
        },
      )
      return new OpenFile(held, input, platform, source, stop, keep)
    } catch (error) {
      await held.close()
      throw error
    }
  }

  /** Aborted when the file closes. */
  get signal() {
    return this.#stop.signal
  }

  /** The limits on reading hold for each call, because a file can stay open for a long time. */
  beginRead() {
    this.session.meter.beginExecution()
  }

  /** The image at each size, until `release`. Other callers get the same copies. */
  async levels({ count, largest = 0, store = 'memory', region }: LevelOptions) {
    const sameArea = (a?: Area, b?: Area) =>
      a === b ||
      (a?.x === b?.x && a?.y === b?.y && a?.width === b?.width && a?.height === b?.height)
    let entry = this.#levels.find(
      ({ options }) =>
        options.count >= count &&
        options.largest <= largest &&
        options.store === store &&
        sameArea(options.region, region),
    )
    if (!entry) {
      const options = { count, largest, store, region }
      const made: Entry = { options, made: openLevels(this, options), users: 0 }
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
      await this.source.close()
      await this.#end()
    })()
    return this.#closing
  }
}
