import type { AbortOptions } from './abort.ts'
import { throwIfAborted } from './abort.ts'
import { invalidInput } from './errors.ts'
import { halfFloat } from './float16.ts'
import type { PixelBlock } from './pixel.ts'
import { rasterSampleBytes } from './sample-bytes.ts'
import type { ScientificPlaneStorage } from './scientific/dataset.ts'

export { rasterSampleBytes }

export type RasterSampleType =
  | 'uint8'
  | 'uint16'
  | 'uint32'
  | 'uint64'
  | 'int8'
  | 'int16'
  | 'int32'
  | 'int64'
  | 'float16'
  | 'float32'
  | 'float64'

export interface RasterFormat {
  readonly sampleType: RasterSampleType
  readonly channels: number
  readonly planar: boolean
}

/**
 * Raster samples use canonical big-endian byte order. For planar blocks, each
 * channel plane starts `planeStride` bytes after the previous plane.
 */
export interface RasterBlock {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly stride: number
  readonly planeStride?: number
  readonly format: RasterFormat
  readonly data: Uint8Array
  readonly release?: () => void
}

/** What a decoder raises while it works. `ScientificStorageCounts` says what the numbers mean. */
export interface DecodeCounter {
  tiles: number
  starts: number
}

export interface RasterDecoder {
  readonly width: number
  readonly height: number
  readonly format: RasterFormat
  /** How the file stores the pixels. A decoder that states it also raises `counter`. */
  readonly storage?: ScientificPlaneStorage
  decode(request?: RasterDecodeRequest): AsyncIterable<RasterBlock>
}

export interface RasterDecodeRequest extends AbortOptions {
  readonly counter?: DecodeCounter
  readonly x?: number
  readonly y?: number
  readonly width?: number
  readonly height?: number
}

export interface RasterDisplayRange {
  readonly black: number
  readonly white: number
}

export interface RasterDisplayOptions {
  readonly channels: readonly [number] | readonly [number, number, number]
  readonly ranges: readonly RasterDisplayRange[]
}

/** Reads one sample from canonical big-endian raster bytes. */
export const readRasterSample = (
  data: Uint8Array,
  view: DataView,
  offset: number,
  sampleType: RasterSampleType,
): number => {
  if (sampleType === 'uint8') return view.getUint8(offset)
  if (sampleType === 'uint16') return view.getUint16(offset, false)
  if (sampleType === 'uint32') return view.getUint32(offset, false)
  if (sampleType === 'uint64') {
    const value = view.getBigUint64(offset, false)
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw invalidInput('Raster uint64 sample exceeds exact numeric conversion')
    }
    return Number(value)
  }
  if (sampleType === 'int8') return view.getInt8(offset)
  if (sampleType === 'int16') return view.getInt16(offset, false)
  if (sampleType === 'int32') return view.getInt32(offset, false)
  if (sampleType === 'int64') {
    const value = view.getBigInt64(offset, false)
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw invalidInput('Raster int64 sample exceeds exact numeric conversion')
    }
    return Number(value)
  }
  if (sampleType === 'float16') return halfFloat(view.getUint16(offset, false))
  if (sampleType === 'float32') return view.getFloat32(offset, false)
  if (sampleType === 'float64') return view.getFloat64(offset, false)
  return data[offset] ?? 0
}

const displayByte = (value: number, range: RasterDisplayRange): number => {
  if (Number.isNaN(value)) return 0
  const scaled = (value - range.black) / (range.white - range.black)
  if (scaled <= 0) return 0
  if (scaled >= 1) return 255
  return Math.round(scaled * 255)
}

export interface ValidatedRasterBlockLayout {
  readonly bytesPerSample: 1 | 2 | 4 | 8
  readonly planeStride: number
}

export const validateRasterBlock = (block: RasterBlock): ValidatedRasterBlockLayout => {
  const bytesPerSample = rasterSampleBytes(block.format.sampleType)
  const { channels, planar } = block.format
  if (
    !Number.isSafeInteger(channels) ||
    channels < 1 ||
    !Number.isSafeInteger(block.width) ||
    block.width < 1 ||
    !Number.isSafeInteger(block.height) ||
    block.height < 1 ||
    !Number.isSafeInteger(block.stride)
  ) {
    throw invalidInput('Scientific raster block has invalid dimensions')
  }
  const rowBytes = block.width * bytesPerSample * (planar ? 1 : channels)
  if (!Number.isSafeInteger(rowBytes) || block.stride < rowBytes) {
    throw invalidInput('Scientific raster block has an invalid row stride')
  }
  const occupiedPlaneBytes = block.stride * (block.height - 1) + rowBytes
  const planeStride = planar ? block.planeStride : occupiedPlaneBytes
  if (
    !Number.isSafeInteger(occupiedPlaneBytes) ||
    planeStride === undefined ||
    !Number.isSafeInteger(planeStride) ||
    planeStride < occupiedPlaneBytes
  ) {
    throw invalidInput('Scientific raster block has an invalid plane stride')
  }
  const requiredBytes = planar
    ? planeStride * (channels - 1) + occupiedPlaneBytes
    : occupiedPlaneBytes
  if (!Number.isSafeInteger(requiredBytes) || block.data.byteLength < requiredBytes) {
    throw invalidInput('Scientific raster block contains truncated sample data')
  }
  return { bytesPerSample, planeStride }
}

export const rasterSampleOffset = (
  block: RasterBlock,
  layout: ValidatedRasterBlockLayout,
  x: number,
  y: number,
  channel: number,
): number =>
  block.format.planar
    ? channel * layout.planeStride + y * block.stride + x * layout.bytesPerSample
    : y * block.stride + (x * block.format.channels + channel) * layout.bytesPerSample

export const rasterToPixels = async function* (
  blocks: AsyncIterable<RasterBlock>,
  options: Readonly<RasterDisplayOptions>,
  abort: Readonly<AbortOptions> = {},
): AsyncGenerator<PixelBlock> {
  if (options.ranges.length !== options.channels.length) {
    throw invalidInput('Raster display ranges must match the selected channels')
  }
  if (
    options.channels.some((channel) => !Number.isSafeInteger(channel) || channel < 0) ||
    options.ranges.some(
      (range) =>
        !Number.isFinite(range.black) ||
        !Number.isFinite(range.white) ||
        range.black === range.white,
    )
  ) {
    throw invalidInput('Raster display selection is invalid')
  }
  for await (const block of blocks) {
    try {
      throwIfAborted(abort.signal)
      const { bytesPerSample, planeStride } = validateRasterBlock(block)
      if (options.channels.some((channel) => channel >= block.format.channels)) {
        throw invalidInput('Raster display channel is outside the block format')
      }
      const outputChannels = options.channels.length
      const outputStride = block.width * outputChannels
      const output = new Uint8Array(outputStride * block.height)
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let row = 0; row < block.height; row += 1) {
        throwIfAborted(abort.signal)
        for (let x = 0; x < block.width; x += 1) {
          for (let selected = 0; selected < outputChannels; selected += 1) {
            const channel = options.channels[selected]
            const range = options.ranges[selected]
            if (channel === undefined || range === undefined) {
              throw invalidInput('Raster display selection is incomplete')
            }
            const source = block.format.planar
              ? channel * planeStride + row * block.stride + x * bytesPerSample
              : row * block.stride + (x * block.format.channels + channel) * bytesPerSample
            output[row * outputStride + x * outputChannels + selected] = displayByte(
              readRasterSample(block.data, view, source, block.format.sampleType),
              range,
            )
          }
        }
      }
      yield {
        x: block.x,
        y: block.y,
        width: block.width,
        height: block.height,
        stride: outputStride,
        format: outputChannels === 1 ? 'gray8' : 'rgb8',
        data: output,
      }
    } finally {
      block.release?.()
    }
  }
}
