import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { inputs } from './inputs.mts'

// Gray16 tiles with known values even across a tile boundary. Each tile is a
// separate Deflate stream. The low byte varies across a row.
function tiled() {
  const side = 4096,
    tile = 256,
    count = (side / tile) ** 2
  const offsets = 8 + 2 + 11 * 12 + 4,
    lengths = offsets + count * 4
  const header = Buffer.alloc(lengths + count * 4)
  header.write('II')
  header.writeUInt16LE(42, 2)
  header.writeUInt32LE(8, 4)
  header.writeUInt16LE(11, 8)
  let pos = 10
  for (const [tag, value] of [
    [256, side],
    [257, side],
    [258, 16],
    [259, 8],
    [262, 1],
    [277, 1],
    [284, 1],
    [322, tile],
    [323, tile],
    [324, offsets],
    [325, lengths],
  ] as const) {
    header.writeUInt16LE(tag, pos)
    header.writeUInt16LE(tag >= 324 ? 4 : 3, pos + 2)
    header.writeUInt32LE(tag >= 324 ? count : 1, pos + 4)
    header.writeUInt32LE(value, pos + 8)
    pos += 12
  }
  const parts = [header],
    raw = Buffer.alloc(tile * tile * 2)
  let offset = header.length
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < tile * tile; j++)
      raw.writeUInt16LE((i * 257 + (j % tile) + Math.floor(j / tile) * 3) & 65535, j * 2)
    const bytes = deflateSync(raw)
    header.writeUInt32LE(offset, offsets + i * 4)
    header.writeUInt32LE(bytes.length, lengths + i * 4)
    parts.push(bytes)
    offset += bytes.length
  }
  return Buffer.concat(parts)
}

export async function picture(id: string) {
  switch (id) {
    case 'geyser':
      return inputs.thumbnail
    case 'deflate-stack':
      return inputs.plane
    case 'filing':
      if (!process.env.PJI_FILING) throw Error('Set PJI_FILING to the 2024 report')
      return readFileSync(process.env.PJI_FILING)
    case 'fans':
      return readFileSync(
        new URL('../../docs-astro/public/demo-data/app/cite/fans-1.pdf', import.meta.url),
      )
    case 'box':
      return readFileSync(new URL('../agent-tasks/inputs/box.gif', import.meta.url))
    case 'portrait':
      return readFileSync(new URL('../agent-tasks/inputs/portrait.webp', import.meta.url))
    case 'tiles':
      return tiled()
  }
  const { default: sharp } = await import('sharp')
  if (id === 'haeckel') {
    const png = scanSource()
    const { jpegPdf } = await import('../../tests/helpers/pdf-jpeg.ts')
    // Pad to a multiple of four for the quarter-size reference.
    const jpeg = await sharp(png)
      .extend({ bottom: 3, background: 'white' })
      .jpeg({ quality: 85 })
      .toBuffer()
    return jpegPdf(jpeg, '', '/DeviceRGB', [], 2548, 3912)
  }
  if (id === 'screens') {
    const parts = [Buffer.alloc(4)]
    for (const side of ['before', 'after']) {
      const input = readFileSync(
        new URL(
          `../../docs-astro/public/demo-data/app/changes/settings-${side}.png`,
          import.meta.url,
        ),
      )
      parts.push(
        await sharp(input)
          .resize(3840, 2160, { fit: 'contain', background: 'white' })
          .png()
          .toBuffer(),
      )
    }
    const first = parts[1],
      prefix = parts[0]
    if (!prefix || !first) throw Error('Missing screenshot')
    prefix.writeUInt32BE(first.length)
    return Buffer.concat(parts)
  }
  if (id === 'progressive')
    return sharp(inputs.thumbnail).resize(3000).jpeg({ progressive: true, quality: 90 }).toBuffer()
  if (id === 'rotated')
    return sharp(inputs.thumbnail)
      .resize(1800)
      .withExif({ IFD0: { Orientation: '6' } })
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 90 })
      .toBuffer()
  if (id !== 'alpha' && id !== 'adam7') throw Error('Unknown image')
  const width = 3072,
    height = 2048
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x)
      const a = ((x >> 8) + (y >> 8)) % 4
      if (a) {
        pixels[i] = x >> 4
        pixels[i + 1] = y >> 4
        pixels[i + 2] = 120
        pixels[i + 3] = 85 * a
      }
    }
  return sharp(pixels, { raw: { width, height, channels: 4 } })
    .png({ progressive: id === 'adam7' })
    .toBuffer()
}

export function scanSource(path = process.env.PJI_SCAN_PNG) {
  if (!path) throw Error('Set PJI_SCAN_PNG to the Haeckel scan')
  const png = readFileSync(path)
  if (
    createHash('sha256').update(png).digest('hex') !==
    'e36e9b0a0769ab467ad19f30e267944cc5746406c8dea143f1994d445b03b417'
  )
    throw Error('Wrong Haeckel scan')
  return png
}
