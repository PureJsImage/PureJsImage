import { invalidInput } from '../errors.ts'
import { type ImageLimits, validateImageDimensions } from '../limits.ts'
import { MemorySource } from '../source.ts'
import {
  decodeJpegNative,
  parseBaselineJpeg,
  parseCoefficientJpegSource,
  writeYcbcrPixel,
} from './jpeg-baseline.ts'

export const decodeTiffJpegRaster = async (
  encoded: Uint8Array,
  width: number,
  rows: number,
  samplesPerPixel: number,
  limits: ImageLimits,
  ycck = false,
): Promise<Uint8Array> => {
  const check = (w: number, h: number) => {
    if (w !== width || h < rows)
      throw invalidInput(
        `TIFF JPEG raster segment dimensions ${w}x${h} do not match ${width}x${rows}`,
      )
    validateImageDimensions(w, h, 1, limits)
  }
  const baseline = parseBaselineJpeg(encoded, false, samplesPerPixel >= 4)
  if (baseline) check(baseline.width, baseline.height)
  const jpeg =
    baseline ??
    (await parseCoefficientJpegSource(
      new MemorySource(encoded),
      check,
      'native',
      limits.maxDecodedBytes,
    ))
  if (!jpeg || jpeg.components.length !== samplesPerPixel)
    throw invalidInput('TIFF JPEG raster segment has the wrong components')
  const decoded = await decodeJpegNative(jpeg, { x: 0, y: 0, width, height: rows })
  if (ycck) {
    // Adobe YCCK stores CMY as YCbCr and inverted K. Keep K separate for the TIFF profile.
    const inks = new Uint8ClampedArray(decoded.buffer, decoded.byteOffset, decoded.length)
    for (let i = 0; i < inks.length; i += 4) {
      writeYcbcrPixel(inks, i, Number(inks[i]), Number(inks[i + 1]), Number(inks[i + 2]))
      inks[i + 3] = 255 - Number(inks[i + 3])
    }
  }
  return decoded
}
