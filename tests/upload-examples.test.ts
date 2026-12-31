import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { type UploadExample, uploadExamples } from '../docs-astro/src/data/upload/examples.ts'
import { allCodecs } from '../src/codec-entries/all.ts'
import { experimentalHeicCodec } from '../src/codec-entries/experimental/heic.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { exifPosition } from '../src/convert/metadata.ts'
import { convert } from '../src/convert/node.ts'
import { inspectGainMapImage } from '../src/hdr/index.ts'
import { inspect } from '../src/inspect/index.ts'
import { defaultImageLimits as limits } from '../src/limits.ts'
import { readXmp } from '../src/photo-metadata.ts'
import { directory } from '../src/photo-tags.ts'
import { header, isDng } from '../src/scientific/formats/dng/header.ts'
import { MemorySource } from '../src/source.ts'
import { createPureJsImageSrgbIcc } from '../src/srgb-icc.ts'
import { adobeRgbProfile, displayP3RgbProfile } from './icc-fixtures.ts'

const folder = '/demo-data/upload/'
function bytesOf(example: UploadExample) {
  const path =
    example.id === 'large'
      ? 'benchmark/agent-tasks/inputs/geyser.jpg'
      : `docs-astro/public${example.url}`
  return readFileSync(path)
}

it('keeps the twenty examples small, credited and in page order', () => {
  expect(uploadExamples).toHaveLength(20)
  expect(uploadExamples.slice(0, 8).map((e) => e.id)).toEqual([
    'sideways',
    'adobe',
    'hdr',
    'logo',
    'motion',
    'print',
    'position',
    'heic',
  ])
  expect(new Set(uploadExamples.map((e) => e.id)).size).toBe(20)
  expect(new Set(uploadExamples.map((e) => e.sha256)).size).toBe(20)
  const added = uploadExamples.filter((e) => e.url.startsWith(folder))
  expect(added.map((e) => e.url.slice(folder.length)).sort()).toEqual(
    readdirSync(`docs-astro/public${folder}`)
      .filter((name) => name !== 'thumbs')
      .sort(),
  )
  expect(Math.max(...added.map((e) => e.bytes))).toBeLessThan(150_000)
  expect(
    uploadExamples.filter((e) => e.id !== 'large').reduce((sum, e) => sum + e.bytes, 0),
  ).toBeLessThan(2_500_000)
  for (const e of uploadExamples) {
    expect(e.title.split(/\s+/).length).toBeLessThanOrEqual(4)
    expect(e.special.length).toBeLessThanOrEqual(60)
    expect(e.source).toMatch(/^https:\/\//)
    if (e.id !== 'renamed' && e.id !== 'large') expect(e.url.endsWith(`/${e.name}`)).toBe(true)
    for (const value of [e.credit, e.licence, e.changes, e.sender, e.mistake, e.check])
      expect(value.trim()).not.toBe('')
  }
})

// The generated TIFF, DNG and GPS directories all use little endian offsets.
function tags(b: Buffer, offset: number) {
  const entries = new Map<number, number>()
  for (let i = 0; i < b.readUInt16LE(offset); i++) {
    const p = offset + 2 + 12 * i
    entries.set(b.readUInt16LE(p), b.readUInt32LE(p + 8))
  }
  return entries
}
function checkGps(data: Uint8Array) {
  const b = Buffer.from(data)
  const root = tags(b, b.readUInt32LE(4))
  expect([...root.keys()]).toEqual([272, 274, 282, 283, 296, 306, 531, 34665, 34853])
  expect([...tags(b, root.get(34665) ?? 0).keys()]).toEqual([
    36864, 37121, 40960, 40961, 40962, 40963,
  ])
  const gps = tags(b, root.get(34853) ?? 0)
  expect([...gps.keys()]).toEqual([1, 2, 3, 4])
  expect([gps.get(1), gps.get(3)]).toEqual([78, 69])
  for (const key of [2, 4]) {
    const p = gps.get(key) ?? 0
    expect(Array.from({ length: 6 }, (_, i) => b.readUInt32LE(p + 4 * i))).toEqual([
      0, 1, 0, 1, 0, 1,
    ])
  }
}

const profiles = {
  'Adobe RGB': adobeRgbProfile(),
  'Display P3': displayP3RgbProfile(),
  sRGB: createPureJsImageSrgbIcc(),
}

it.each(uploadExamples)('$id matches its bytes, pictures and metadata', async (e) => {
  const b = bytesOf(e)
  expect(b.length).toBe(e.bytes)
  expect(createHash('sha256').update(b).digest('hex')).toBe(e.sha256)
  const source = new MemorySource(b)
  const facts = e.facts
  expect(facts.position).toBe(e.id === 'position')
  expect(b.toString('latin1')).not.toMatch(
    /BodySerialNumber|LensSerialNumber|CameraOwnerName|GPSLatitude|GPSLongitude|dc:creator|photoshop:AuthorsPosition/i,
  )
  if (e.id === 'raw') {
    expect(e.type).toBe('image/x-adobe-dng')
    expect(await isDng(source, {})).toBe(true)
    const { info, width, height } = await header(source, {})
    expect(facts).toEqual({
      format: 'dng',
      stored: [width, height],
      upright: [width, height],
      bitDepth: info.bits,
      orientation: info.orientation,
      frames: 1,
      pages: 1,
      position: false,
      profile: null,
      pictures: info.pictures.map((p) => p.role),
    })
    expect(info.cfa).toEqual([0, 1, 1, 2])
    expect(info.pictures.map((p) => p.compression)).toEqual([1, 7])
    const raw = tags(b, 8)
    expect([...raw.keys()]).toEqual([
      256, 257, 258, 259, 262, 273, 277, 278, 279, 33421, 33422, 50706, 50708, 50721, 50728, 50778,
    ])
    const preview = tags(b, 512)
    expect([...preview.keys()]).toEqual([254, 256, 257, 258, 259, 262, 273, 277, 278, 279])
    const jpeg = b.subarray(preview.get(273))
    const pixels = await sharp(jpeg).raw().toBuffer()
    const mosaic = b.subarray(raw.get(273), preview.get(273))
    expect(mosaic).toHaveLength(width * height)
    expect(
      mosaic.every((v, i) => v === pixels[i * 3 + (i % 2) + (Math.floor(i / width) % 2)]),
    ).toBe(true)
    expect((await sharp(jpeg).metadata()).exif).toBeUndefined()
    return
  }
  const codec = e.id === 'heic' ? experimentalHeicCodec : allCodecs.find((c) => c.detect(b))
  if (!codec) throw Error(e.name)
  const m = await codec.metadata(source, limits)
  const { width, height } = m
  if (e.id !== 'renamed') expect(e.type).toBe(e.id === 'heic' ? 'image/heic' : m.mimeType)
  expect(facts.format).toBe(m.format)
  expect(facts.stored).toEqual([width, height])
  expect(facts.orientation).toBe(m.orientation ?? 1)
  expect(facts.upright).toEqual((m.orientation ?? 1) >= 5 ? [height, width] : [width, height])
  expect(facts.bitDepth).toBe(m.bitDepth)
  expect(facts.pages).toBe(m.format === 'tiff' ? m.frames : 1)
  expect(facts.frames).toBe(m.format === 'tiff' ? 1 : m.frames)
  const meta = await codec.preservedMetadata?.(source, limits)
  expect(meta?.icc).toEqual(facts.profile ? profiles[facts.profile] : undefined)
  expect(meta?.exif ? exifPosition(meta.exif) : false).toBe(facts.position)
  if (e.id === 'position') {
    const renamed = new File([Uint8Array.from(b)], 'new.jpg')
    const copied = await codec.preservedMetadata?.(
      new MemorySource(new Uint8Array(await renamed.arrayBuffer())),
      limits,
    )
    if (!copied?.exif) throw Error('Missing position')
    checkGps(copied.exif)
  } else if (e.id === 'sideways') expect(meta?.exif).toEqual(directory({ orientation: 6 }))
  else if (e.id === 'heic') expect(meta?.exif).toEqual(directory({ software: 'PureJsImage' }))
  else expect(meta?.exif).toBeUndefined()

  let pictures = ['main']
  switch (e.id) {
    case 'sideways': {
      const stripped = await sharp(b).jpeg().toBuffer()
      const result = await sharp(stripped).metadata()
      expect(result.orientation).toBeUndefined()
      expect([result.width, result.height]).toEqual([400, 600])
      break
    }
    case 'hdr': {
      const gain = await inspectGainMapImage(b)
      expect(gain).toMatchObject({
        status: 'valid',
        gainMapDimensions: { width: 127, height: 96 },
        gainMapRange: { start: 40916, end: b.length },
      })
      expect((await inspectGainMapImage(b.subarray(0, 40916))).status).toBe('invalid')
      pictures.push('gain map')
      break
    }
    case 'large':
      expect(e.url).toContain('geyser')
      expect(width * height * 4).toBe(96_000_000)
      break
    case 'heic': {
      expect(m.resolutionLevels).toBe(2)
      expect(await codec.metadata(source, limits, { resolutionLevel: 1 })).toMatchObject({
        width: 80,
        height: 120,
        orientation: 6,
      })
      const result = await convert(b, { format: 'png' }, { codecs: [experimentalHeicCodec] })
      expect(await sharp(result.bytes).metadata()).toMatchObject({ width: 600, height: 400 })
      pictures.push('thumbnail')
      break
    }
    case 'depth': {
      const encoded = (await readXmp(b))?.match(/GDepth:Data="([^"]+)"/)?.[1]
      if (!encoded) throw Error('Missing depth')
      const mask = Buffer.from(encoded, 'base64')
      expect(await pngCodec.metadata(new MemorySource(mask), limits)).toMatchObject({
        width,
        height,
      })
      const pixels = await sharp(mask).greyscale().raw().toBuffer()
      expect([pixels[0], pixels[200 * width + 320], pixels[390 * width]]).toEqual([0, 128, 246])
      pictures.push('depth map')
      break
    }
    case 'motion': {
      const start = b.length - 41196
      expect(b.readUInt16BE(start - 2)).toBe(0xffd9)
      expect(await readXmp(b.subarray(0, start))).toContain('GCamera:MicroVideo="1"')
      expect(await readXmp(b.subarray(0, start))).toContain('GCamera:MicroVideoOffset="41196"')
      expect(b.toString('ascii', start + 4, start + 8)).toBe('ftyp')
      expect(b.readUInt32BE(b.indexOf('trun', start) + 8)).toBe(30)
      pictures.push('movie')
      break
    }
    case 'adobe':
    case 'p3': {
      const managed = await sharp(b).raw().toBuffer()
      const ignored = await sharp(b, { ignoreIcc: true }).raw().toBuffer()
      expect(managed.some((v, i) => Math.abs(v - ignored.readUInt8(i)) > 50)).toBe(true)
      const { changes } = await convert(b, { format: 'webp' }, { describe: true })
      expect(changes.map((c) => c.code)).toContain('COLOR_CONVERTED')
      break
    }
    case 'print':
      expect(m.colorSpace).toBe('ycck')
      expect((await sharp(b).metadata()).channels).toBe(4)
      expect((await sharp(b).toColourspace('srgb').raw().toBuffer()).length).toBe(
        width * height * 3,
      )
      break
    case 'logo': {
      expect(m.hasAlpha).toBe(true)
      expect((await sharp(await sharp(b).jpeg().toBuffer()).metadata()).hasAlpha).toBe(false)
      const alpha = await sharp(b).extractChannel('alpha').raw().toBuffer()
      expect(alpha.filter((v) => v > 0 && v < 255)).toHaveLength(47532)
      const web = await convert(
        b,
        { format: 'webp', quality: 78, metadata: 'none', color: 'srgb', width: 1600 },
        { describe: true, verify: true },
      )
      expect((await sharp(web.bytes).extractChannel('alpha').raw().toBuffer()).equals(alpha)).toBe(
        true,
      )
      break
    }
    case 'screen': {
      const pixels = await sharp(b).raw().toBuffer()
      const copy = await sharp(await sharp(b).jpeg({ quality: 80 }).toBuffer())
        .raw()
        .toBuffer()
      expect(pixels.equals(copy)).toBe(false)
      break
    }
    case 'apng': {
      expect(b.indexOf('IDAT')).toBeGreaterThan(0)
      expect(b.indexOf('IDAT')).toBeLessThan(b.indexOf('fcTL'))
      const hull = Buffer.from('ff6482', 'hex')
      const positions = new Set<number>()
      for (let offset = 8; offset < b.length; ) {
        const size = b.readUInt32BE(offset)
        const type = b.toString('ascii', offset + 4, offset + 8)
        if (type === 'IDAT' || type === 'fdAT') {
          // Each picture has one chunk. Frame data starts with a sequence number.
          const start = offset + (type === 'IDAT' ? 8 : 12)
          const pixels = inflateSync(b.subarray(start, offset + 8 + size))
          const row = pixels.subarray(330 * (width * 3 + 1) + 1, 331 * (width * 3 + 1))
          if (type === 'IDAT') expect(row.includes(hull)).toBe(false)
          else positions.add(row.indexOf(hull))
        }
        offset += size + 12
      }
      expect(positions.has(-1)).toBe(false)
      expect(positions.size).toBe(12)
      pictures = ['poster', 'animation']
      break
    }
    case 'fax': {
      let offset = b.readUInt32LE(4)
      for (let i = 0; i < 2; i++) {
        const page = tags(b, offset)
        expect(page.get(259)).toBe(4)
        for (const tag of [315, 34665, 34853, 700]) expect(page.has(tag)).toBe(false)
        offset = b.readUInt32LE(offset + 2 + page.size * 12)
      }
      expect(offset).toBe(0)
      expect(
        (await convert(b, { format: 'png', width: 80 })).changes.some(
          (c) => c.code === 'FRAMES_DROPPED',
        ),
      ).toBe(true)
      pictures = ['page']
      break
    }
    case 'sunrise': {
      const raw = await sharp(b).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer()
      const values = new Uint16Array(raw.buffer, raw.byteOffset, raw.length / 2)
      const small = await sharp(b).raw().toBuffer()
      expect([values[2], values[width * 3 + 2]]).toEqual([26624, 26669])
      expect([small[2], small[width * 3 + 2]]).toEqual([104, 104])
      break
    }
    case 'bmp':
      expect(b.readUInt32LE(30)).toBe(1)
      expect(width * height * 3).toBe(798720)
      break
    case 'psd': {
      const layers = (await inspect(b)).layers
      expect(layers?.count).toBe(2)
      pictures = ['composite', ...(layers?.items.map((l) => l.name) ?? [])]
      break
    }
    case 'renamed':
      expect(e.name).toBe('island.jpg')
      expect(e.type).toBe('image/jpeg')
      expect(m.format).toBe('webp')
      break
    case 'cut':
      await expect(convert(b, { format: 'png' })).rejects.toMatchObject({
        code: 'TRUNCATED_INPUT',
        message: expect.stringContaining('255 of 480'),
      })
      break
  }
  expect(facts.pictures).toEqual(pictures)
})

it('keeps all twenty pairs of previews under 200 KB together', async () => {
  let total = 0
  for (const { id } of uploadExamples) {
    for (const suffix of ['', '-before']) {
      const data = readFileSync(`docs-astro/public${folder}thumbs/${id}${suffix}.webp`)
      total += data.length
      expect(await sharp(data).metadata()).toMatchObject({
        format: 'webp',
        width: 288,
        height: 180,
      })
    }
  }
  expect(total).toBeLessThan(200000)
})
