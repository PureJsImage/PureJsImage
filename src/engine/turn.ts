import { throwIfAborted } from '../abort.ts'

/** Let other work go first. A timer would wait for a second in a hidden browser tab. */
export function nextTurn() {
  return new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(undefined)
  })
}

/**
 * A clock for long loops. `if (turns.due) await turns.next()` lets a timer or a button cancel them.
 * Without a signal nothing can cancel, and the loops run in one go.
 */
export class Turns {
  readonly signal: AbortSignal | undefined
  #end = performance.now() + 100

  constructor(signal: AbortSignal | undefined) {
    this.signal = signal
  }

  get due(): boolean {
    return this.signal !== undefined && performance.now() > this.#end
  }

  async next(): Promise<void> {
    await nextTurn()
    throwIfAborted(this.signal)
    this.#end = performance.now() + 100
  }
}

/** Finish long work in short turns, so that a timer or a button can cancel it. */
export async function inTurns<T>(steps: Generator<undefined, T>, turns: Turns): Promise<T> {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    if (turns.due) await turns.next()
  }
}

/** The same work in one go, for callers that cannot wait. */
export function atOnce<T>(steps: Generator<undefined, T>): T {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}
