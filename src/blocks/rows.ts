import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import type { PixelBlock } from '../pixel.ts'

/**
 * Rows of a decoder that can only move down. A read below the last one continues where it stopped,
 * and a read further up starts the decoder again.
 */
export class RowReader {
  readonly #start: () => AsyncGenerator<PixelBlock>
  readonly #rowBytes: number
  // The next row that the decoder gives.
  #position = 0
  #rows: AsyncGenerator<PixelBlock> | undefined
  #block: PixelBlock | undefined

  constructor(rowBytes: number, start: () => AsyncGenerator<PixelBlock>) {
    this.#rowBytes = rowBytes
    this.#start = start
  }

  async stop() {
    const active = this.#rows
    this.#block?.release?.()
    this.#block = undefined
    this.#rows = undefined
    this.#position = 0
    await active?.return(undefined)
  }

  /** Complete rows without gaps. */
  async read(top: number, count: number, signal?: AbortSignal): Promise<Uint8Array> {
    const rowBytes = this.#rowBytes
    const bytes = new Uint8Array(count * rowBytes)
    try {
      if (top < this.#position) await this.stop()
      this.#rows ??= this.#start()
      while (this.#position < top + count) {
        if (!this.#block) {
          throwIfAborted(signal)
          const next = await this.#rows.next()
          if (next.done) throw invalidInput('Incomplete pixel rows')
          this.#block = next.value
        }
        const { y, height, stride, data } = this.#block
        const end = Math.min(y + height, top + count)
        for (let row = Math.max(this.#position, top); row < end; row++) {
          const from = (row - y) * stride
          bytes.set(data.subarray(from, from + rowBytes), (row - top) * rowBytes)
        }
        this.#position = Math.max(this.#position, end)
        if (this.#position < y + height) break
        this.#block.release?.()
        this.#block = undefined
      }
    } catch (error) {
      await this.stop()
      throw error
    }
    return bytes
  }
}
