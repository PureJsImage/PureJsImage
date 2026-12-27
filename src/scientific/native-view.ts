import { arrays } from '../engine/tile.ts'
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

type ViewConstructor = new (buffer: ArrayBufferLike, offset: number, length: number) => NumericArray

/** The same bytes as samples of the machine. */
export const nativeView = (data: Uint8Array, sampleType: NumericSampleType): NumericArray => {
  if (sampleType === 'uint8') return data
  const View: ViewConstructor = arrays[sampleType]
  const length = Math.floor(data.byteLength / numericSampleBytes(sampleType))
  return new View(data.buffer, data.byteOffset, length)
}
