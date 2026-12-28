import { limitExceeded } from './errors.ts'
import type { TemporaryStore } from './runtime.ts'

export const memoryTemporaryStoreLimit = 64 * 1024 * 1024

const memoryChunkBytes = 1024 * 1024

/** The chunks that a read or a write touches: bytes `from` to `to` of the call lie at `offset` of a chunk. */
export function storedChunks(
  closed: boolean,
  position: number,
  length: number,
  storeBytes: number,
  chunkBytes: number,
) {
  if (closed) throw new Error('Temporary store is closed')
  if (position < 0 || position + length > storeBytes)
    throw new Error('Temporary access exceeds its bounded store')
  const chunks: { index: number; offset: number; from: number; to: number }[] = []
  for (let from = 0; from < length; ) {
    const offset = (position + from) % chunkBytes
    const to = Math.min(length, from + chunkBytes - offset)
    chunks.push({ index: Math.floor((position + from) / chunkBytes), offset, from, to })
    from = to
  }
  return chunks
}

export class MemoryTemporaryStore implements TemporaryStore {
  readonly #expectedBytes: number
  readonly #chunks = new Map<number, Uint8Array>()
  #closed = false

  constructor(expectedBytes: number, maxMemoryBytes = Infinity) {
    if (expectedBytes > maxMemoryBytes)
      throw limitExceeded(
        `Temporary store needs ${expectedBytes} bytes, memory limit is ${maxMemoryBytes}`,
      )
    this.#expectedBytes = expectedBytes
  }

  async read(position: number, target: Uint8Array): Promise<void> {
    for (const { index, offset, from, to } of this.#parts(position, target)) {
      const chunk = this.#chunks.get(index)
      if (!chunk) throw new Error('Temporary data is truncated')
      target.set(chunk.subarray(offset, offset + to - from), from)
    }
  }

  async write(position: number, data: Uint8Array): Promise<void> {
    for (const { index, offset, from, to } of this.#parts(position, data)) {
      let chunk = this.#chunks.get(index)
      if (!chunk) {
        const rest = this.#expectedBytes - index * memoryChunkBytes
        chunk = new Uint8Array(Math.min(memoryChunkBytes, rest))
        this.#chunks.set(index, chunk)
      }
      chunk.set(data.subarray(from, to), offset)
    }
  }

  #parts(position: number, { byteLength }: Uint8Array) {
    return storedChunks(this.#closed, position, byteLength, this.#expectedBytes, memoryChunkBytes)
  }

  async close(): Promise<void> {
    this.#closed = true
    this.#chunks.clear()
  }
}
