import type { FileHandle } from 'node:fs/promises'

/**
 * Node.js ends the process when it collects an open file handle. If a caller forgets to close a
 * view or an image, keep the handle until its owner is collected, and close it then.
 */
export const forgottenFiles = new FinalizationRegistry<Pick<FileHandle, 'close'>>((handle) => {
  handle.close().catch(() => {})
})
