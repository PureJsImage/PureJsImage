import { invalidInput } from '../errors.ts'
import { floatToHalf } from '../float16-encode.ts'
import type { RasterSampleType } from '../raster.ts'

export {
  rasterSampleOffset,
  readRasterSample,
  type ValidatedRasterBlockLayout,
  validateRasterBlock,
} from '../raster.ts'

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
