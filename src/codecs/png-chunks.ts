import { invalidInput, limitExceeded } from '../errors.ts'

const smallFileChunks = 10_000
const bytesPerDataChunk = 256

/**
 * Bounds the time a file can cost through chunk headers alone. A file may use one image data
 * chunk for each row and for every 256 bytes. Encoders write 4 KiB or more into each chunk, or
 * flush once per row, so the size of an image does not matter.
 */
export class PngChunkBudget {
  readonly #rows: number
  #dataChunks = 0
  #dataBytes = 0
  #otherChunks = 0

  constructor(rows: number) {
    this.#rows = rows
  }

  addData(length: number): void {
    this.#dataChunks += 1
    this.#dataBytes += length
    if (
      this.#dataChunks >
      smallFileChunks + this.#rows + Math.floor(this.#dataBytes / bytesPerDataChunk)
    )
      throw limitExceeded('PNG image data is split into too many small chunks')
  }

  addOther(): void {
    this.#otherChunks += 1
    if (this.#otherChunks > smallFileChunks)
      throw invalidInput('PNG contains too many chunks besides its image data')
  }
}
