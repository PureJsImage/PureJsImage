export const clock = globalThis.performance ?? Date

/** Let other work go first. A timer would wait for a second in a hidden browser tab. */
export function nextTurn() {
  if (typeof MessageChannel !== 'function')
    return typeof setTimeout === 'function'
      ? new Promise<void>((resolve) => setTimeout(resolve, 0))
      : Promise.resolve()
  return new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(undefined)
  })
}
