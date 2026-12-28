import { invalidInput } from '../errors.ts'
import { type PixelFormat, pixelBytesPerPixel } from '../pixel.ts'

export const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
export const scanlineBlockRows = 32

// Keep 32-row batches for narrow images. For wide rows, let the consumer
// work on up to 64 KiB (at least one row) while more scanlines inflate.
export const decodeBlockRows = (stride: number): number =>
  stride <= 8192 ? scanlineBlockRows : Math.max(1, Math.floor(65_536 / stride))

export const isPng = (header: Uint8Array): boolean =>
  signature.every((byte, index) => header[index] === byte)

export const bytesPerPixel = (format: PixelFormat): number => {
  if (/^(?:gray|rgba?)(?:8|16)$/u.test(format)) return pixelBytesPerPixel(format)
  throw invalidInput(`PNG does not support ${format} encoder input`)
}

export const paeth = (left: number, up: number, upperLeft: number): number => {
  const prediction = left + up - upperLeft
  const leftDistance = Math.abs(prediction - left)
  const upDistance = Math.abs(prediction - up)
  const upperLeftDistance = Math.abs(prediction - upperLeft)
  if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) return left
  return upDistance <= upperLeftDistance ? up : upperLeft
}
