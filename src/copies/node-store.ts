import type { FileHandle } from 'node:fs/promises'
import { damaged, type Store } from './lists.ts'

export function nodeStore(handle: FileHandle, size: number): Store {
  return {
    size,
    async read(offset, length, buffer) {
      if (offset < 0 || offset + length > this.size || length > 64 * 1024 * 1024) damaged()
      const bytes = buffer?.subarray(0, length) ?? new Uint8Array(length)
      let pos = 0
      while (pos < length) {
        const { bytesRead } = await handle.read(bytes, pos, length - pos, offset + pos)
        if (!bytesRead) damaged()
        pos += bytesRead
      }
      return bytes
    },
    async write(offset, bytes) {
      let pos = 0
      while (pos < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, pos, bytes.length - pos, offset + pos)
        if (!bytesWritten) damaged()
        pos += bytesWritten
      }
      this.size = Math.max(this.size, offset + pos)
    },
    sync: () => handle.sync(),
    async truncate(size) {
      await handle.truncate(size)
      this.size = size
    },
  }
}
