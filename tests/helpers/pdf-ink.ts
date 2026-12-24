import sharp from 'sharp'
import { bits, page, region, segment } from './jbig2.ts'
import { objects, parts, streamObject } from './pdf.ts'

// The mask shows eight short black lines. The hidden rows between them are white.
export async function thinInk(mode: 'plain' | 'stretch' | 'paper' = 'plain') {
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
  const photo = (extra: string) =>
    streamObject(
      `${size}/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/DCTDecode${extra}`,
      jpeg.toString('latin1'),
    )
  const draw = '256 0 0 256 0 0 cm /X Do'
  const items =
    mode === 'paper'
      ? parts(`q ${draw} Q 256 0 0 256 0 0 cm /Y Do`, photo(''), '', [photo('/Mask 7 0 R'), mask])
      : parts(mode === 'stretch' ? '256 0 0 350 0 -90 cm /X Do' : draw, photo('/Mask 6 0 R'), '', [
          mask,
        ])
  items[1] = items[1]?.replace('[0 0 2 1]', '[0 0 256 256]') ?? ''
  return objects(items)
}

export function maskedScan(paper = false) {
  // A solid black layer made with imagecodecs.jpeg2k_encode(numpy.zeros((1024,1024),numpy.uint8),codecformat='J2K').
  const black = Buffer.from(
    '/0//UQApAAAAAAQAAAAEAAAAAAAAAAAAAAAEAAAABAAAAAAAAAAAAAABBwEB/1IADAAAAAEABQQEAAH/XAATQEBISFBISFBISFBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAAeAAH/k9+AQBFQVK//b4+NgICAgID/2Q==',
    'base64',
  )
  // The same call with numpy.full((1024,1024),255,numpy.uint8). Decode has no effect on JPEG 2000.
  const white = Buffer.from(
    '/0//UQApAAAAAAQAAAAEAAAAAAAAAAAAAAAEAAAABAAAAAAAAAAAAAABBwEB/1IADAAAAAEABQQEAAH/XAATQEBISFBISFBISFBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAAeAAH/k8+0IBQAXK//f+zngICAgID/2Q==',
    'base64',
  )
  const cover = page(1024, 1024)
  const word = bits(`00100110101000000101000${'11'.repeat(31)}`)
  const samples = Buffer.alloc(512 * 512, 255)
  for (let i = 0; i < 96; i++) {
    const x = (i * 177) % 480,
      y = (i * i * 13) % 496
    cover.push(...segment(i + 2, 38, [...region(56, 32, x * 2, y * 2), 1, ...word]))
    for (let j = y; j < y + 16; j++) samples.fill(0, 512 * j + x, 512 * j + x + 28)
  }
  const size = '/Subtype/Image/Width 1024/Height 1024'
  const layer = (data: Buffer, extra = '') =>
    streamObject(`${size}/Filter/JPXDecode/ColorSpace/DeviceGray${extra}`, data.toString('latin1'))
  const mask = streamObject(
    `${size}/Filter/JBIG2Decode/ImageMask true`,
    Buffer.from(cover).toString('latin1'),
  )
  const draw = '1024 0 0 1024 0 0 cm'
  const items = paper
    ? parts(`q ${draw} /X Do Q ${draw} /Y Do`, layer(white), '', [
        layer(black, '/Mask 7 0 R'),
        mask,
      ])
    : parts(`${draw} /X Do`, layer(black, '/Mask 6 0 R'), '', [mask])
  items[1] = items[1]?.replace('[0 0 2 1]', '[0 0 1024 1024]') ?? ''
  const file = new File([Uint8Array.from(objects(items))], 'scan.pdf')
  const of = Buffer.concat([Buffer.from('P5\n512 512\n255\n'), samples])
  return { file, of }
}
