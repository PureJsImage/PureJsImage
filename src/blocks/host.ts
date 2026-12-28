import { combineAbortSignals } from '../abort.ts'
import { clock, nextTurn } from '../engine/turn.ts'
import { invalidInput } from '../errors.ts'
import { needsHost } from '../host-globals.ts'
import type { OpenFile, OpenInput } from '../view/open-file.ts'
import type { StepReport, TraceOptions } from '../view/trace.ts'
import type { ImageView, ViewOptions } from '../view/view.ts'
import type { Answer, Cost, Wanted } from './session.ts'
import type { Request } from './sources.ts'

interface Waiting {
  readonly wanted: Wanted
  readonly resolve: (answer: Answer) => void
  readonly reject: (reason: unknown) => void
}

export interface HostOptions {
  /** Side of the tiles that are kept. Only tests set it. */
  readonly size?: number | undefined
  /** Bytes of finished work that stay between results. The file stays open then. */
  readonly keep?: number | undefined
}

/** Milliseconds after which a repeated read is worth a sentence in the report. */
const slow = 1000

/**
 * Everything that the chains of one opening share. Results that are asked for in the same turn of
 * the event loop are planned together. Later ones wait, so one job at a time uses the memory.
 */
export class Host {
  readonly #input: OpenInput
  readonly #size: number | undefined
  readonly #keep: number
  readonly #stop: AbortController
  /** Files that are open for a view, for a trace or until `close`. */
  readonly #files = new Set<Promise<OpenFile>>()
  #queue: Waiting[] = []
  #running: Promise<void> | undefined
  #longest = 0
  #opened: Promise<void> | undefined
  #kept: Promise<OpenFile> | undefined

  constructor(input: OpenInput, { size, keep = 0 }: HostOptions = {}) {
    needsHost('AbortController')
    this.#stop = new AbortController()
    this.#input = input
    this.#size = size
    this.#keep = keep
  }

  get input() {
    return this.#input
  }

  #check() {
    this.#stop.signal.throwIfAborted()
  }

  /** Answer one request, together with the others of this turn. */
  async ask(wanted: Wanted): Promise<Answer> {
    this.#check()
    const { signal } = wanted
    signal?.throwIfAborted()
    const { promise, resolve, reject } = Promise.withResolvers<Answer>()
    const waiting = { wanted, resolve, reject }
    const stop = () => {
      // A running request is stopped by its engine.
      if (this.#queue.includes(waiting)) reject(signal?.reason)
      this.#queue = this.#queue.filter((item) => item !== waiting)
    }
    signal?.addEventListener('abort', stop)
    this.#queue.push(waiting)
    this.#running ??= this.#run()
    try {
      return await promise
    } finally {
      signal?.removeEventListener('abort', stop)
    }
  }

  /** Open the file for a view or a trace. Nothing else uses it. */
  #open(signal?: AbortSignal, keep?: number): Promise<OpenFile> {
    const { select, ...input } = this.#input
    const stop = combineAbortSignals(combineAbortSignals(this.#stop.signal, select.signal), signal)
    const file = import('../view/open-file.ts').then(({ OpenFile }) =>
      OpenFile.open({ ...input, select: { ...select, signal: stop } }, keep),
    )
    this.#files.add(file)
    file.catch(() => this.#files.delete(file))
    return file
  }

  /** The file that stays open. */
  #keptFile(): Promise<OpenFile> {
    if (!this.#kept) {
      const file = this.#open(undefined, this.#keep)
      this.#kept = file
      // A file that was not there can be there the next time.
      file.catch(() => {
        if (this.#kept === file) this.#kept = undefined
      })
    }
    return this.#kept
  }

  /** The file for a view or a trace, and what to do with it at the end. */
  async #take(signal?: AbortSignal) {
    this.#check()
    signal?.throwIfAborted()
    if (this.#keep) return { file: await this.#keptFile(), end: async () => {} }
    const opened = this.#open(signal)
    const file = await opened
    const end = async () => {
      this.#files.delete(opened)
      await file.close()
    }
    return { file, end }
  }

  /** The image of a program in tiles. */
  async view(program: Request, options: ViewOptions): Promise<ImageView> {
    const { checkView, viewOf } = await import('../view/view.ts')
    checkView(options)
    const { file, end } = await this.#take(options.signal)
    try {
      return await viewOf(file, await file.pictured(program), options, end)
    } catch (error) {
      await end()
      throw error
    }
  }

  /** A small picture of each step, as soon as it is made. */
  async *trace(program: Request, options: TraceOptions): AsyncGenerator<StepReport, void> {
    const { checkTrace, traceOf } = await import('../view/trace.ts')
    checkTrace(options)
    const { file, end } = await this.#take(options.signal)
    try {
      yield* traceOf(file, program, options)
    } finally {
      await end()
    }
  }

  async #answer(group: readonly Waiting[]) {
    const wanted = group.map(({ wanted }) => wanted)
    const options = {
      again: this.#longest > slow,
      answered(request: number, result: PromiseSettledResult<Answer>) {
        const waiting = group[request]
        if (result.status === 'fulfilled') waiting?.resolve(result.value)
        else waiting?.reject(result.reason)
      },
    }
    if (this.#keep) {
      const { answerFrom } = await import('../view/answers.ts')
      await answerFrom(await this.#keptFile(), wanted, options)
      return
    }
    const { runTogether } = await import('./session.ts')
    await runTogether(this.#input, wanted, {
      ...options,
      ...(this.#size === undefined ? {} : { size: this.#size }),
      signal: this.#stop.signal,
    })
  }

  async #run() {
    await nextTurn()
    while (this.#queue.length) {
      const group = this.#queue
      this.#queue = []
      const start = clock.now()
      try {
        await this.#answer(group)
      } catch (error) {
        // The input cannot be opened. Requests that have an answer keep it.
        for (const { reject } of group) reject(error)
      }
      this.#longest = Math.max(this.#longest, clock.now() - start)
    }
    this.#running = undefined
  }

  /** Plan some requests. Only the headers are read. */
  async plan(requests: readonly Wanted[]): Promise<{
    readonly answers: readonly PromiseSettledResult<unknown>[]
    readonly cost: Cost
  }> {
    this.#check()
    const { runTogether } = await import('./session.ts')
    return runTogether(this.#input, requests, {
      ...(this.#size === undefined ? {} : { size: this.#size }),
      dry: true,
      signal: this.#stop.signal,
    })
  }

  /** Open the input once and report a file or a selection that cannot be used. */
  open(): Promise<void> {
    if (this.#keep) return this.#keptFile().then(() => undefined)
    this.#opened ??= this.plan([]).then(() => undefined)
    return this.#opened
  }

  /** Stop all work, and close every file. */
  async close(): Promise<void> {
    if (!this.#stop.signal.aborted)
      this.#stop.abort(invalidInput('This image was closed. Open it again.'))
    for (const file of this.#files) await (await file.catch(() => undefined))?.close()
    await this.#running
  }
}
