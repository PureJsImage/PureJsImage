import { invalidInput } from '../errors.ts'
import { uint16BigEndian, uint32BigEndian } from './helpers.ts'
import type { PngRegion } from './png.ts'
import type { ImageDataRun } from './png-chunks.ts'

export interface PngFrame extends PngRegion {
  readonly durationMs: number
  readonly disposal: number
  readonly over: boolean
  /** Set by the frame's first image data chunk. */
  data: ImageDataRun | undefined
}

// Keep source offsets, never compressed copies of the frames. fcTL and fdAT
// share one sequence counter. Only an fcTL before IDAT includes the default image.
export class PngAnimationIndex {
  readonly frames: PngFrame[] = []
  readonly loop: number
  #sequence = 0
  #defaultFrame: PngFrame | undefined
  #frameBytes = 0

  constructor(loop: number) {
    if (loop > 0x7fff_ffff) throw invalidInput('APNG play count is invalid')
    this.loop = loop
  }

  #checkSequence(bytes: Uint8Array): void {
    if (uint32BigEndian(bytes, 0) !== this.#sequence)
      throw invalidInput('APNG chunk sequence is invalid')
    this.#sequence += 1
  }

  control(
    bytes: Uint8Array,
    width: number,
    height: number,
    isDefault: boolean,
    count: number,
  ): void {
    this.#checkSequence(bytes)
    this.#checkData()
    if (this.frames.length >= count) throw invalidInput('APNG has too many frames')
    const w = uint32BigEndian(bytes, 4)
    const h = uint32BigEndian(bytes, 8)
    const x = uint32BigEndian(bytes, 12)
    const y = uint32BigEndian(bytes, 16)
    if (!w || !h || x + w > width || y + h > height)
      throw invalidInput('APNG frame rectangle is outside the canvas')
    if (isDefault && (w !== width || h !== height))
      throw invalidInput('APNG default frame must cover the entire canvas')
    const disposal = bytes[24]
    const blend = bytes[25]
    if (disposal === undefined || disposal > 2 || blend === undefined || blend > 1)
      throw invalidInput('Invalid APNG disposal or blend operation')
    const frame: PngFrame = {
      width: w,
      height: h,
      x,
      y,
      durationMs: (1000 * uint16BigEndian(bytes, 20)) / (uint16BigEndian(bytes, 22) || 100),
      disposal: disposal === 2 && this.frames.length === 0 ? 1 : disposal,
      over: blend === 1,
      data: undefined,
    }
    if (isDefault) this.#defaultFrame = frame
    this.frames.push(frame)
    this.#frameBytes = 0
  }

  defaultData(data: ImageDataRun, length: number): void {
    if (!this.#defaultFrame) return
    this.#defaultFrame.data = data
    this.#frameBytes += length
  }

  data(sequence: Uint8Array, offset: number, length: number): void {
    this.#checkSequence(sequence)
    const frame = this.frames.at(-1)
    if (!frame || frame === this.#defaultFrame)
      throw invalidInput('APNG fdAT requires a separate frame control')
    frame.data ??= { type: 'fdAT', offset, checkTrailing: false }
    this.#frameBytes += length - 4
  }

  #checkData(): void {
    if (this.frames.length > 0 && this.#frameBytes === 0)
      throw invalidInput('APNG frame has no image data')
  }

  finish(count: number): void {
    this.#checkData()
    if (this.frames.length !== count) throw invalidInput('APNG frame count does not match acTL')
  }
}
