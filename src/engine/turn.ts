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

const longestTurn = 100

/** Finish long work in short turns, so that a timer or a button can cancel it. */
export async function inTurns<T>(
  steps: Generator<undefined, T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  let start = performance.now()
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() - start < longestTurn) continue
    await nextTurn()
    throwIfAborted(signal)
    start = performance.now()
  }
}

/** The same work in one go, for callers that cannot wait. */
export function atOnce<T>(steps: Generator<undefined, T>): T {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}
