import sharp from 'sharp'
import { bits, page, region, segment } from './jbig2.ts'
import { objects, parts, streamObject } from './pdf.ts'

// The mask shows eight short black lines. The hidden rows between them are white.
export async function thinInk() {
  const width = 256,
    height = 256
  const cover = page(width, height)
  const ink = Buffer.alloc(width * height, 255)
  for (let y = 64; y < 80; y += 2) {
    cover.push(
      ...segment(2 + y, 38, [...region(56, 1, 32, y), 1, ...bits('00100110101000000101000')]),
    )
    ink.fill(0, y * width, (y + 1) * width)
  }
  const size = '/Subtype/Image/Width 256/Height 256'
  const mask = streamObject(
    `${size}/Filter/JBIG2Decode/ImageMask true`,
    Buffer.from(cover).toString('latin1'),
  )
  const jpeg = await sharp(ink, { raw: { width, height, channels: 1 } })
    .toColourspace('b-w')
    .jpeg({ quality: 95 })
    .toBuffer()
  if (jpeg.length * 80 >= width * height) throw Error('Expected less than 0.1 bit per pixel')
  const color = streamObject(
    `${size}/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/DCTDecode/Mask 6 0 R`,
    jpeg.toString('latin1'),
  )
  const items = parts('256 0 0 256 0 0 cm /X Do', color, '', [mask])
  items[1] = items[1]?.replace('[0 0 2 1]', '[0 0 256 256]') ?? ''
  return objects(items)
}
