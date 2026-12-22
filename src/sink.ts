import { invalidInput } from './errors.ts'

// Stream adapters can interrupt a blocked write when the caller cancels toSink().
export const sinkSignal = Symbol.for('purejsimage.sinkSignal')

export interface ImageSink {
  /** @internal */
  [sinkSignal]?(signal: AbortSignal): void
  write(chunk: Uint8Array): Promise<void>
  /**
   * Replace bytes that were already written. The next `write` still adds to the end. Memory and
   * files can do this. A plain stream cannot, and leaves it out.
   */
  patch?(offset: number, bytes: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(reason: unknown): Promise<void>
}

export function checkPatch(offset: number, bytes: Uint8Array, written: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + bytes.byteLength > written)
    throw invalidInput('A sink can only replace bytes that were already written')
}

// Node can use larger compressed output pages for buffers owned by toBuffer.
export const collectedImageSinks = new WeakSet<ImageSink>()

export class Uint8ArraySink implements ImageSink {
  readonly #chunks: Uint8Array[] = []
  #length = 0
  #closed = false

  async write(chunk: Uint8Array): Promise<void> {
    if (this.#closed) throw new Error('Cannot write to a closed sink')
    // Node Buffer.slice() is a view. The writer may immediately reuse it.
    this.#chunks.push(Uint8Array.from(chunk))
    this.#length += chunk.byteLength
  }

  async patch(offset: number, bytes: Uint8Array): Promise<void> {
    if (this.#closed) throw new Error('Cannot write to a closed sink')
    checkPatch(offset, bytes, this.#length)
    let start = 0
    for (const chunk of this.#chunks) {
      const from = Math.max(offset, start)
      const to = Math.min(offset + bytes.byteLength, start + chunk.byteLength)
      if (from < to) chunk.set(bytes.subarray(from - offset, to - offset), from - start)
      start += chunk.byteLength
      if (start >= offset + bytes.byteLength) return
    }
  }

  async close(): Promise<void> {
    this.#closed = true
  }

  async abort(_reason: unknown): Promise<void> {
    this.#chunks.length = 0
    this.#length = 0
    this.#closed = true
  }

  toUint8Array(): Uint8Array {
    const output = new Uint8Array(this.#length)
    let offset = 0
    for (const chunk of this.#chunks) {
      output.set(chunk, offset)
      offset += chunk.byteLength
    }
    return output
  }
}
