import { nextTurn } from '../engine/turn.ts'
import { invalidInput } from '../errors.ts'
import type { Answer, Cost, RunInput, Wanted } from './session.ts'

interface Waiting {
  readonly wanted: Wanted
  readonly resolve: (answer: Answer) => void
  readonly reject: (reason: unknown) => void
}

/** Milliseconds after which a repeated read is worth a sentence in the report. */
const slow = 1000

/**
 * Everything that the chains of one opening share. Results that are asked for in the same turn of
 * the event loop are planned together. Later ones wait, so one job at a time uses the memory.
 */
export class Host {
  readonly #input: RunInput
  readonly #size: number | undefined
  #queue: Waiting[] = []
  #running = false
  #closed = false
  #longest = 0
  #opened: Promise<void> | undefined

  /** `size` is the side of the tiles that are kept. Only tests set it. */
  constructor(input: RunInput, size?: number) {
    this.#input = input
    this.#size = size
  }

  get input() {
    return this.#input
  }

  #check() {
    if (this.#closed) throw invalidInput('This image was closed. Open it again.')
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
    if (!this.#running) void this.#run()
    try {
      return await promise
    } finally {
      signal?.removeEventListener('abort', stop)
    }
  }

  async #run() {
    this.#running = true
    await nextTurn()
    while (this.#queue.length) {
      const group = this.#queue
      this.#queue = []
      const start = performance.now()
      try {
        const { runTogether } = await import('./session.ts')
        await runTogether(
          this.#input,
          group.map(({ wanted }) => wanted),
          {
            ...(this.#size === undefined ? {} : { size: this.#size }),
            again: this.#longest > slow,
            answered(request, result) {
              const waiting = group[request]
              if (result.status === 'fulfilled') waiting?.resolve(result.value)
              else waiting?.reject(result.reason)
            },
          },
        )
      } catch (error) {
        // The input cannot be opened. Requests that have an answer keep it.
        for (const { reject } of group) reject(error)
      }
      this.#longest = Math.max(this.#longest, performance.now() - start)
    }
    this.#running = false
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
    })
  }

  /** Open the input once and report a file or a selection that cannot be used. */
  open(): Promise<void> {
    this.#opened ??= this.plan([]).then(() => undefined)
    return this.#opened
  }

  async close(): Promise<void> {
    this.#closed = true
  }
}
