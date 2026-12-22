// The page side of the workers.
import type { Calls, Message, Name, Reply } from './protocol.ts'

export interface CallOptions<K extends Name> {
  readonly signal?: AbortSignal
  readonly part?: (part: Calls[K]['part']) => void
}

/** Make the bitmaps of an answer from the pixels or the file that the worker sent. */
async function makeBitmaps(answer: unknown) {
  if (typeof answer !== 'object' || answer === null) return
  for (const holder of [answer, 'picture' in answer ? answer.picture : undefined]) {
    if (typeof holder !== 'object' || holder === null) continue
    for (const key of ['bitmap', 'small']) {
      const sent: unknown = Reflect.get(holder, key)
      if (sent instanceof ImageData || sent instanceof Blob)
        Reflect.set(holder, key, await createImageBitmap(sent))
    }
  }
}

export class Client {
  readonly #worker: Worker
  readonly #waiting = new Map<
    number,
    { part?: (part: never) => void; resolve(value: never): void; reject(reason: unknown): void }
  >()
  #last = 0
  /** Answers arrive in order, also when one of them needs time for its bitmaps. */
  #received: Promise<void> = Promise.resolve()

  constructor() {
    this.#worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    this.#worker.addEventListener('message', ({ data }: MessageEvent<Reply>) => {
      this.#received = this.#received.then(() => this.#receive(data)).catch(reportError)
    })
    this.#worker.addEventListener('error', (event) => {
      event.preventDefault()
      this.#fail(new Error('The image worker stopped. Try a smaller file, or reload the page.'))
    })
  }

  async #receive({ id, part, give, error }: Reply) {
    if (!this.#waiting.has(id)) return
    let problem = error
    try {
      await makeBitmaps(part ?? give)
    } catch (cause) {
      problem = String(cause)
    }
    const waiting = this.#waiting.get(id)
    if (!waiting) return
    if (part !== undefined && problem === undefined) return waiting.part?.(part as never)
    this.#waiting.delete(id)
    if (problem === undefined) waiting.resolve(give as never)
    else waiting.reject(new Error(problem))
  }

  #fail(reason: Error) {
    for (const { reject } of this.#waiting.values()) reject(reason)
    this.#waiting.clear()
  }

  call<K extends Name>(
    name: K,
    ask: Calls[K]['ask'],
    { signal, part }: CallOptions<K> = {},
  ): Promise<Calls[K]['give']> {
    const id = ++this.#last
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const stop = () => {
        if (!this.#waiting.delete(id)) return
        this.#worker.postMessage({ id, stop: true } satisfies Message)
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', stop, { once: true })
      const end = () => signal?.removeEventListener('abort', stop)
      this.#waiting.set(id, {
        ...(part ? { part } : {}),
        resolve(value: Calls[K]['give']) {
          end()
          resolve(value)
        },
        reject(reason) {
          end()
          reject(reason)
        },
      })
      this.#worker.postMessage({ id, name, ask })
    })
  }

  close() {
    this.#worker.terminate()
    this.#fail(new Error('The file was closed.'))
  }
}

export const wasStopped = (error: unknown) =>
  error instanceof DOMException && error.name === 'AbortError'

/** How long a run may still show an old value after a newer one has come, in milliseconds. */
const patience = 150
const mostPatience = 2400

/**
 * Runs one job at a time and keeps only the newest one that waits. A short job may finish, so that
 * a moving slider keeps showing pictures. Stopping at every change would show almost none. After a
 * stopped job the next one gets twice the time, so that slow steps show pictures too.
 */
export class Newest {
  #running: { stop: AbortController; since: number } | undefined
  #waiting: ((signal: AbortSignal) => Promise<void>) | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #patience = patience

  run(job: (signal: AbortSignal) => Promise<void>) {
    this.#waiting = job
    const running = this.#running
    if (!running) return void this.#next()
    this.#timer ??= setTimeout(
      () => {
        this.#patience = Math.min(mostPatience, 2 * this.#patience)
        running.stop.abort()
      },
      Math.max(0, this.#patience - (performance.now() - running.since)),
    )
  }

  stop() {
    this.#waiting = undefined
    this.#running?.stop.abort()
  }

  async #next() {
    while (this.#waiting) {
      const job = this.#waiting
      this.#waiting = undefined
      const stop = new AbortController()
      this.#running = { stop, since: performance.now() }
      try {
        await job(stop.signal)
      } catch (error) {
        if (!stop.signal.aborted) reportError(error)
      }
      if (performance.now() - this.#running.since < patience) this.#patience = patience
      clearTimeout(this.#timer)
      this.#timer = undefined
      this.#running = undefined
    }
  }
}
