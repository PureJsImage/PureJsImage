import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { stepFailure } from '../blocks/definitions.ts'
import type { Input } from '../blocks/engine.ts'
import { connect as region } from '../blocks/region/kernel.ts'
import { openSource, type Source, type SourceOptions } from '../blocks/source.ts'
import type { Context, Step } from '../blocks/step.ts'
import { Engine } from '../engine/engine.ts'
import { limitExceeded } from '../errors.ts'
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

const mib = 2 ** 20
/** Decoded tiles that stay for the next request, when the caller does not choose. */
export const defaultCacheBytes = 64 * mib

const context: Context = { step: 0, block: 'open', images: new Map() }

/** Keep a file open until `close`. */
async function hold(input: FileInput, signal: AbortSignal | undefined) {
  const select = { ...input.select, ...(signal ? { signal } : {}) }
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

/** A file that stays open, with one engine for everything that is read from it. */
export class OpenFile {
  readonly session: Session
  readonly platform: PreviewPlatform
  readonly select: SourceOptions
  readonly source: Source
  readonly engine: Engine
  /** The complete image at the chosen level, as it is shown. */
  readonly first: Step
  readonly disk: FileInput['disk']
  /** Why nothing can be read after `close`. */
  readonly closed = limitExceeded('This image is closed.')
  readonly #stop: AbortController
  readonly #end: () => Promise<void>
  readonly #levels: { readonly options: Required<LevelOptions>; made: Promise<Levels> }[] = []
  #closing: Promise<void> | undefined

  private constructor(
    { session, select, close }: Awaited<ReturnType<typeof hold>>,
    input: FileInput,
    platform: PreviewPlatform,
    source: Source,
    stop: AbortController,
    keep: number,
  ) {
    this.session = session
    this.platform = platform
    this.select = select
    this.source = source
    this.disk = input.disk
    this.first = source.step(1)
    const limit = session.inspection.limits.maxWorkingBytes - source.readerBytes
    this.engine = new Engine(limit, { keep: Math.min(keep, Math.floor(limit / 2)) })
    this.#stop = stop
    this.#end = close
  }

  static async open(input: FileInput, keep = defaultCacheBytes): Promise<OpenFile> {
    const stop = new AbortController()
    const signal = combineAbortSignals(input.select.signal, stop.signal)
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

  get signal() {
    return this.#stop.signal
  }

  /** The limits on reading hold for each tile, because a view can stay open for a long time. */
  beginRead() {
    this.session.meter.beginExecution()
  }

  /** The region of `open`, in an image of any size. */
  cut(step: Step): Step {
    const { x = 0, y = 0, width = 0, height = 0 } = this.select.region ?? {}
    return this.select.region ? region(step, { x, y, width, height }, context) : step
  }

  /** The image at each size. Later calls get the same copies when these are enough. */
  async levels(options: Required<LevelOptions>): Promise<Levels> {
    const known = this.#levels.find(
      ({ options: { count, largest, store } }) =>
        count >= options.count && largest <= options.largest && store === options.store,
    )
    if (known) return known.made
    const entry = { options, made: openLevels(this, options) }
    this.#levels.push(entry)
    entry.made.catch(() => {
      this.#levels.splice(this.#levels.indexOf(entry), 1)
    })
    return entry.made
  }

  /** Stop everything, and close the file and every temporary file. */
  close(): Promise<void> {
    this.#closing ??= (async () => {
      this.#stop.abort(this.closed)
      await this.engine.idle()
      for (const { made } of this.#levels) await (await made.catch(() => undefined))?.close()
      await this.source.close()
      await this.#end()
    })()
    return this.#closing
  }
}
