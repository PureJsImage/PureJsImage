import { invalidInput } from '../errors.ts'
import { halfFloat } from '../float16.ts'
import { floatToHalf } from '../float16-encode.ts'
import type { RasterBlock, RasterSampleType } from '../raster.ts'
import { rasterSampleBytes } from '../sample-bytes.ts'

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

/** Reads one exact 64-bit integer sample from canonical big-endian raster bytes. */
export const readRasterBigIntSample = (
  view: DataView,
  offset: number,
  sampleType: 'uint64' | 'int64',
): bigint =>
  sampleType === 'uint64' ? view.getBigUint64(offset, false) : view.getBigInt64(offset, false)

/** Writes one exact 64-bit integer sample using canonical big-endian raster bytes. */
export const writeRasterBigIntSample = (
  view: DataView,
  offset: number,
  sampleType: 'uint64' | 'int64',
  value: bigint,
): void => {
  if (sampleType === 'uint64') {
    if (value < 0n || value > (1n << 64n) - 1n) {
      throw invalidInput(`Scientific uint64 sample ${value} is outside uint64`)
    }
    view.setBigUint64(offset, value, false)
    return
  }
  if (value < -(1n << 63n) || value > (1n << 63n) - 1n) {
    throw invalidInput(`Scientific int64 sample ${value} is outside int64`)
  }
  view.setBigInt64(offset, value, false)
}

/** Writes one numeric sample using the raster model's canonical big-endian byte order. */
export const writeRasterSample = (
  view: DataView,
  offset: number,
  sampleType: RasterSampleType,
  value: number,
): void => {
  if (sampleType === 'uint8') view.setUint8(offset, value)
  else if (sampleType === 'uint16') view.setUint16(offset, value, false)
  else if (sampleType === 'uint32') view.setUint32(offset, value, false)
  else if (sampleType === 'uint64' || sampleType === 'int64') {
    if (!Number.isSafeInteger(value)) {
      throw invalidInput(`Scientific ${sampleType} sample requires an exact safe integer`)
    }
    writeRasterBigIntSample(view, offset, sampleType, BigInt(value))
  } else if (sampleType === 'int8') view.setInt8(offset, value)
  else if (sampleType === 'int16') view.setInt16(offset, value, false)
  else if (sampleType === 'int32') view.setInt32(offset, value, false)
  else if (sampleType === 'float16') view.setUint16(offset, floatToHalf(value), false)
  else if (sampleType === 'float32') view.setFloat32(offset, value, false)
  else view.setFloat64(offset, value, false)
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
