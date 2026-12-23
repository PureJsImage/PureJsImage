import type { NumericArray, NumericSampleType } from './numeric-tile.ts'

/** @internal */
export const numericSampleBytes = (sampleType: NumericSampleType): 1 | 2 | 4 | 8 => {
  if (sampleType === 'uint8' || sampleType === 'int8') return 1
  if (sampleType === 'uint16' || sampleType === 'int16') return 2
  if (sampleType === 'uint32' || sampleType === 'int32' || sampleType === 'float32') {
    return 4
  }
  return 8
}

/** The same bytes as samples of the machine. */
export const nativeView = (data: Uint8Array, sampleType: NumericSampleType): NumericArray => {
  if (sampleType === 'uint8') return data
  if (sampleType === 'int8') return new Int8Array(data.buffer, data.byteOffset, data.byteLength)
  const bytes = numericSampleBytes(sampleType)
  const length = Math.floor(data.byteLength / bytes)
  if (sampleType === 'uint16') return new Uint16Array(data.buffer, data.byteOffset, length)
  if (sampleType === 'uint32') return new Uint32Array(data.buffer, data.byteOffset, length)
  if (sampleType === 'uint64') return new BigUint64Array(data.buffer, data.byteOffset, length)
  if (sampleType === 'int64') return new BigInt64Array(data.buffer, data.byteOffset, length)
  if (sampleType === 'int16') return new Int16Array(data.buffer, data.byteOffset, length)
  if (sampleType === 'int32') return new Int32Array(data.buffer, data.byteOffset, length)
  if (sampleType === 'float32') return new Float32Array(data.buffer, data.byteOffset, length)
  return new Float64Array(data.buffer, data.byteOffset, length)
}
