import type { RasterSampleType } from './raster.ts'

export const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1

// The pipeline uses big-endian bytes. Swap bytes, not values, to preserve float bits.
export const swapSampleBytes = (bytes: Uint8Array, size: number): void => {
  if (!littleEndian || size === 1) return
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (size === 2) {
    for (let i = 0; i < bytes.length; i += 2) view.setUint16(i, view.getUint16(i, true))
  } else if (size === 8) {
    for (let i = 0; i < bytes.length; i += 8) {
      const low = view.getUint32(i, true)
      view.setUint32(i, view.getUint32(i + 4, true))
      view.setUint32(i + 4, low)
    }
  } else {
    for (let i = 0; i < bytes.length; i += 4) view.setUint32(i, view.getUint32(i, true))
  }
}

export const rasterSampleBytes = (sampleType: RasterSampleType): 1 | 2 | 4 | 8 => {
  if (sampleType === 'uint8' || sampleType === 'int8') return 1
  if (sampleType === 'uint16' || sampleType === 'int16' || sampleType === 'float16') return 2
  if (sampleType === 'uint32' || sampleType === 'int32' || sampleType === 'float32') {
    return 4
  }
  return 8
}
