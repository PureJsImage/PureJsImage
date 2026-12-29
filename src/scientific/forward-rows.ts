import { type AbortOptions, throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { hostClass } from '../host-globals.ts'
import type { CropOptions } from '../pipeline.ts'
import type { PixelBlock } from '../pixel.ts'
import type { RasterBlock } from '../raster.ts'

type Block = PixelBlock | RasterBlock

interface Decode<T> {
  /** The plane that is decoded. */
  readonly key: unknown
  /** Plane row of the first row that this decode gives. */
  readonly top: number
  readonly blocks: AsyncIterator<T>
  readonly stop: AbortController
  /** Next row to give out. */
  row: number
  /** Decoded rows below the last read. */
  rest?: T | undefined
}

/** Copy some rows, so that a small part does not keep a large block alive. */
function copyRows<T extends Block>(block: T, y: number, height: number): T {
  const { stride, data } = block
  const from = (y - block.y) * stride
  const bytes = height * stride
  const part = { ...block, y, height, release: undefined }
  if (!('planeStride' in block) || block.planeStride === undefined)
    return { ...part, data: data.slice(from, from + bytes) }
  const { planeStride, format } = block
  const planes = new Uint8Array(format.channels * bytes)
  for (let channel = 0; channel < format.channels; channel++) {
    const start = channel * planeStride + from
    planes.set(data.subarray(start, start + bytes), channel * bytes)
  }
  return { ...part, planeStride: bytes, data: planes }
}

async function close({ blocks }: Decode<Block>) {
  try {
    await blocks.return?.()
  } catch {
    // Nobody reads from this decode any more.
  }
}

/**
 * Reads complete rows from a decoder that can only move down. A read below the last one continues
 * where it stopped. The dataset keeps one decoder and its small working memory between two reads.
 * It is given up at the last row, by a read further up, by an error and by a cancelled read. With
 * `alone`, tiles of that many rows can be decoded alone, and a read that skips one starts there.
 */
export class ForwardRows<T extends Block> {
  #kept: Decode<T> | undefined

  /**
   * `start` decodes complete rows from `y` to the bottom of the plane. It must use the given signal
   * and not the one of a read, because the decoder can outlive that read.
   */
  async *read(
    key: unknown,
    { y, height, signal }: Readonly<Pick<CropOptions, 'y' | 'height'> & AbortOptions>,
    planeHeight: number,
    start: (y: number, signal: AbortSignal) => AsyncIterable<T>,
    alone = Number.POSITIVE_INFINITY,
  ): AsyncGenerator<T> {
    const bottom = y + height
    // A second read at the same time finds nothing here and starts its own decoder.
    let decode = this.#kept
    this.#kept = undefined
    const skips = decode && Math.floor(y / alone) > Math.ceil(decode.row / alone)
    if (decode && (decode.key !== key || decode.row > y || skips)) {
      await close(decode)
      decode = undefined
    }
    if (!decode) {
      const stop = new (hostClass('AbortController'))()
      const blocks = start(y, stop.signal)[Symbol.asyncIterator]()
      decode = { key, top: y, blocks, stop, row: y }
    }
    const active = decode
    const abort = () => active.stop.abort(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    let complete = false
    try {
      while (active.row < bottom) {
        throwIfAborted(signal)
        let block = active.rest
        active.rest = undefined
        if (!block) {
          const next = await active.blocks.next()
          if (next.done) throw invalidInput('The decoder ended before the last row')
          block = { ...next.value, y: active.top + next.value.y }
        }
        const end = block.y + block.height
        const from = Math.max(block.y, y)
        const to = Math.min(end, bottom)
        active.row = Math.max(active.row, to)
        if (from >= to) {
          block.release?.()
        } else if (from === block.y && to === end) {
          yield block
        } else {
          const part = copyRows(block, from, to - from)
          if (to < end) active.rest = copyRows(block, to, end - to)
          block.release?.()
          yield part
        }
      }
      // The checks behind the last row run when the decoder is asked once more.
      if (bottom < planeHeight) complete = true
      else if (!(await active.blocks.next()).done)
        throw invalidInput('The decoder returned more rows than the plane has')
    } finally {
      signal?.removeEventListener('abort', abort)
      const other = complete ? this.#kept : active
      if (complete) this.#kept = active
      if (other) await close(other)
    }
  }
}
