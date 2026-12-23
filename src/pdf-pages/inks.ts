import { decodeBaselineJpeg, parseBaselineJpeg, writeYcbcrPixel } from '../codecs/jpeg-baseline.ts'
import { rowColors, type Space, unsupported } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
import type { Figure } from '../readers/pdf/pages.ts'
import { bad } from '../readers/pdf/syntax.ts'

// PDF applies Decode to the four samples before converting the inks to RGB.
// A regular JPEG decode has already combined black with the other colors.
export async function inkPicture(file: File, fig: Figure, space: Space, scale: 1 | 4 | 8 = 1) {
  const { source } = fig
  // A spot color JPEG stores one tint per sample. Reduce it before conversion.
  const channels = space.kind === 'cmyk' ? 4 : 1
  const width = Math.ceil(fig.width / scale),
    height = Math.ceil(fig.height / scale)
  const jpeg = parseBaselineJpeg(await file.data(source, true), false)
  if (jpeg?.components.length !== channels)
    return unsupported('baseline JPEG with the wrong number of components')
  if (fig.width !== jpeg.width || fig.height !== jpeg.height) bad()
  const d = source.dict
  const decode = d.has('Decode') ? file.nums(d.get('Decode'), channels * 2) : undefined
  const convert = rowColors(width, 8, space, decode)
  const pixels = new Uint8Array(width * height * 3)
  let y = 0
  for await (const band of decodeBaselineJpeg(
    jpeg,
    { x: 0, y: 0, width, height },
    scale,
    undefined,
    false,
    channels,
  )) {
    try {
      if (file.budget.turns.due) await file.budget.turns.next()
      if (band.stride !== width * channels || y + band.height > height) bad()
      if (jpeg.colorTransform === 'ycck') {
        const data = new Uint8ClampedArray(
          band.data.buffer,
          band.data.byteOffset,
          band.stride * band.height,
        )
        for (let p = 0; p < data.length; p += 4) {
          writeYcbcrPixel(data, p, Number(data[p]), Number(data[p + 1]), Number(data[p + 2]))
          data[p] = 255 - Number(data[p])
          data[p + 1] = 255 - Number(data[p + 1])
          data[p + 2] = 255 - Number(data[p + 2])
        }
      }
      const out = pixels.subarray(y * width * 3)
      const colors = convert(band.data, band.height, 0, width, undefined, out)
      if (colors !== out) out.set(colors)
      y += band.height
    } finally {
      band.release?.()
    }
  }
  if (y !== height) bad()
  return { width, height, pixels, alpha: undefined }
}
