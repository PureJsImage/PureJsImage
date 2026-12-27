/**
 * Wait until a compression stream has handed over the output it still holds.
 * Node throws an error that nobody can catch, and stops the process, when such a stream is
 * cancelled right after a read.
 */
export const outputSettled = (): Promise<void> =>
  typeof setTimeout === 'function'
    ? new Promise((resolve) => setTimeout(resolve, 0))
    : Promise.resolve()

/** Stop reading early. The error that made the caller stop is the one to report, so none is thrown. */
export const cancelReader = async (
  reader: { cancel(reason?: unknown): Promise<void> } | undefined,
  reason?: unknown,
): Promise<void> => {
  await outputSettled()
  await reader?.cancel(reason).catch(() => undefined)
}
