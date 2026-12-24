import sharp from 'sharp'
import { pdf, streamObject } from './pdf.ts'

export async function figureCrop() {
  const width = 172,
    height = 150
  let seed = 51
  const data = Buffer.from(
    Uint8Array.from({ length: width * height }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed >>> 24
    }),
  )
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data[y * width + x] = Number(data[(y - (y % 3)) * width + x - (x % 3)])
  const image = streamObject(
    `/Subtype/Image /Width ${width} /Height ${height} /BitsPerComponent 8 /ColorSpace/DeviceGray`,
    data.toString('latin1'),
  )
  const crop = await sharp(data, { raw: { width, height, channels: 1 } })
    .extract({ left: 19, top: 16, width: 128, height: 112 })
    .png()
    .toBuffer()
  return { paper: pdf('q 1 0 0 1 0 0 cm /X Do Q', image), crop }
}
