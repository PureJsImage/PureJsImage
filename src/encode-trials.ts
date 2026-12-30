import { throwIfAborted } from './abort.ts'
import type { EncodeRequest, ImageEncoder } from './codec.ts'
import type { PixelBlock } from './pixel.ts'
import { type ImageSink, sinkSignal } from './sink.ts'

// Never allocate the caller's entire budget up front. Once a file overflows, discard its chunks
// but finish consuming rows, so validation and caching still run and the full size is known.
export class TrialSink implements ImageSink {
  readonly chunks: Uint8Array[] = []
  readonly limit: number
  bytes = 0

  constructor(limit: number) {
    this.limit = limit
  }

  async write(chunk: Uint8Array) {
    if (!chunk.length) return
    this.bytes += chunk.length
    if (this.bytes > this.limit) this.chunks.length = 0
    else this.chunks.push(Uint8Array.from(chunk))
  }

  async close() {}
  async abort() {
    this.chunks.length = 0
  }
}

export interface CachedRows {
  readonly request: EncodeRequest
  readonly pixels: PixelBlock
}

// Copy only the rendered samples. In particular, never retain a decoder-owned
// view, its release callback, or the padding around a cropped row.
export const captureRows = (encoder: ImageEncoder, { stride, data }: PixelBlock): ImageEncoder => {
  return {
    async write(block) {
      await encoder.write(block)
      const start = block.y * stride
      if (block.stride === stride) data.set(block.data.subarray(0, block.height * stride), start)
      else {
        for (let y = 0; y < block.height; y++) {
          const from = y * block.stride
          data.set(block.data.subarray(from, from + stride), start + y * stride)
        }
      }
    },
    finish: () => encoder.finish(),
    async abort(reason) {
      await encoder.abort?.(reason)
    },
  }
}

export interface Candidate {
  readonly file: TrialSink
  readonly width: number
  readonly height: number
  readonly quality: number
}

const qualitySlots = 101

// The best file overlaps the current trial, then its contiguous copy during delivery.
export const trialReservation = (limit: number, file: number) =>
  qualitySlots + 2 * Math.min(limit, file)

// Probe both endpoints, then bisect. After the bracket closes, check the
// nearest untested qualities above the best fit. Size can reverse or plateau.
export const findQuality = async (
  attempt: (quality: number) => Promise<Candidate>,
  limit: number,
  floor: number,
  ceiling: number,
  remaining: number,
  smallerWidth?: number,
): Promise<Candidate | undefined> => {
  const tried = new Uint8Array(qualitySlots)
  let high = ceiling
  let quality = ceiling
  let best: Candidate | undefined
  for (let i = 0; i < remaining; i++) {
    const candidate = await attempt(quality)
    tried[quality] = 1
    if (candidate.file.bytes <= limit) {
      best = candidate
      if (quality === ceiling) break
    } else {
      if (quality === floor && smallerWidth !== undefined && smallerWidth < candidate.width)
        return undefined
      high = Math.min(high, quality - 1)
    }
    const low = best ? best.quality + 1 : floor
    if (!tried[floor]) quality = floor
    else if (low <= high) quality = Math.floor((low + high) / 2)
    else {
      quality = low
      while (quality <= ceiling && tried[quality]) quality++
      if (quality > ceiling) break
    }
  }
  return best
}

export const deliver = async (file: TrialSink, sink?: ImageSink, signal?: AbortSignal) => {
  throwIfAborted(signal)
  if (!sink) {
    const data = new Uint8Array(file.bytes)
    let offset = 0
    for (const chunk of file.chunks) {
      data.set(chunk, offset)
      offset += chunk.length
    }
    return data
  }
  try {
    if (signal) sink[sinkSignal]?.(signal)
    for (const chunk of file.chunks) {
      await sink.write(chunk)
      throwIfAborted(signal)
    }
    await sink.close()
  } catch (error) {
    try {
      await sink.abort(error)
    } catch {}
    throw error
  }
}
