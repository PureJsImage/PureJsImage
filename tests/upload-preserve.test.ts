import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import type { ImageCodec } from '../src/codec.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { convert, convertMany, explainConvert } from '../src/convert/node.ts'
import type { ConvertRecipe } from '../src/convert/recipe.ts'
import { readXmp } from '../src/photo-metadata.ts'
import { npyFile } from './helpers/engine-job.ts'

const source = () =>
  sharp({ create: { width: 12, height: 8, channels: 4, background: '#93623180' } })
const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description xmlns:c="http://purl.org/dc/elements/1.1/" xmlns:p="http://ns.adobe.com/photoshop/1.0/" xmlns:t="http://ns.adobe.com/tiff/1.0/" t:Make="wrong" p:Credit="Studio &amp; Co" p:City="private">
<c:creator><rdf:Seq><rdf:li>Zoë&#10;Lee</rdf:li><rdf:li>小林</rdf:li></rdf:Seq></c:creator>
<c:rights><rdf:Alt><rdf:li xml:lang="x-default">© Test</rdf:li><rdf:li xml:lang="fr">private</rdf:li></rdf:Alt></c:rights>
</rdf:Description></rdf:RDF></x:xmpmeta>`
const tagged = () =>
  source()
    .withExif({
      IFD0: { Make: 'Camera', Model: 'One', Artist: 'wrong', ImageDescription: 'private' },
      IFD2: {
        DateTimeOriginal: '2024:02:29 11:00:01',
        OffsetTimeOriginal: '-04:30',
        SubSecTimeOriginal: '031',
        BodySerialNumber: 'private',
      },
    })
    .withXmp(xmp)
    .jpeg()
    .toBuffer()
const formats = ['jpeg', 'png', 'webp', 'avif'] as const

describe('metadata on upload', () => {
  it.each(['tiff', 'cog', 'ome-tiff', 'npy', 'ome-zarr'] as const)(
    'reports omitted camera tags on %s data output',
    async (format) => {
      const input = await tagged()
      const result = await convert(input, { format, metadata: 'basic' }, { verify: true })
      expect(result.changes).toContainEqual(
        expect.objectContaining({ code: 'METADATA_DROPPED', because: 'metadata' }),
      )
      expect(result.bytes).toEqual((await convert(input, { format })).bytes)
      const plan = await explainConvert(input, { format, metadata: 'basic' })
      expect(plan.changes).toContainEqual(
        expect.objectContaining({ code: 'METADATA_DROPPED', because: 'metadata' }),
      )
      if (format === 'tiff') {
        const info = await sharp(result.bytes).metadata()
        expect(info.exif).toBeUndefined()
        expect(info.xmp).toBeUndefined()
      }
    },
  )

  it.each(formats)('rebuilds only camera, time and attribution fields in %s', async (format) => {
    const input = await tagged()
    const result = await convert(input, { format, metadata: 'basic' }, { verify: true })
    const { exif, orientation } = await sharp(result.bytes).metadata()
    expect(orientation ?? 1).toBe(1)
    for (const value of ['Camera', 'One', '2024:02:29 11:00:01', '-04:30', '031'])
      expect(exif?.includes(value), value).toBe(true)
    const xml = await readXmp(result.bytes)
    for (const value of ['Zoë Lee', '小林', '© Test', 'Studio &amp; Co'])
      expect(xml).toContain(value)
    for (const value of ['private', 'wrong']) {
      expect(exif?.includes(value)).toBe(false)
      expect(xml).not.toContain(value)
    }
    expect(result.report).not.toContain('Zoë')
    const again = await convert(result.bytes, { format: 'webp', lossless: true, metadata: 'basic' })
    expect(await readXmp(again.bytes)).toBe(xml)
  })
  it('removes records and trailing bytes from accepted files, also with a byte limit and a sink', async () => {
    const input = Buffer.concat([await tagged(), Buffer.from('private')])
    const chunks: Uint8Array[] = []
    const made = await convert(
      input,
      { accept: ['jpeg'], metadata: 'none', maxBytes: 2048 },
      {
        sink: {
          async write(chunk) {
            chunks.push(chunk)
          },
          async close() {},
          async abort() {},
        },
      },
    )
    const data = Buffer.concat(chunks)
    expect(made.unchanged).toBe(false)
    expect(data.length).toBe(made.size)
    expect(data.includes('private')).toBe(false)
    expect(data.readUInt16BE(data.length - 2)).toBe(0xffd9)
    expect((await sharp(data).metadata()).exif).toBeUndefined()
    expect(await readXmp(data)).toBeUndefined()
  })
  it('counts the fresh blocks in the limit and refuses GIF before writing', async () => {
    const input = await tagged()
    const plain = await convert(input, { format: 'png' })
    await expect(
      convert(input, { format: 'png', metadata: 'basic', maxBytes: plain.size }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(explainConvert(input, { format: 'gif', metadata: 'basic' })).rejects.toThrow(/GIF/)
  })
  it('uses the declared IIM encoding and skips the caption', async () => {
    const input = await source().jpeg().toBuffer()
    const field = (record: number, id: number, value: string) =>
      Buffer.concat([
        Buffer.from([28, record, id, 0, Buffer.byteLength(value)]),
        Buffer.from(value),
      ])
    const data = Buffer.concat([
      field(1, 90, '\x1b%G'),
      field(2, 80, 'Zoë'),
      field(2, 110, 'Desk'),
      field(2, 116, 'Owner'),
      field(2, 120, 'private'),
      field(2, 55, '20240229'),
      field(2, 60, '114501+0530'),
    ])
    const resource = Buffer.concat([
      Buffer.from('Photoshop 3.0\0' + '8BIM'),
      Buffer.from([4, 4, 0, 0, 0, 0, 0, data.length]),
      data,
      Buffer.alloc(data.length % 2),
    ])
    const bytes = Buffer.concat([
      input.subarray(0, 2),
      Buffer.from([255, 237, 0, resource.length + 2]),
      resource,
      input.subarray(2),
    ])
    const output = await convert(bytes, { format: 'png', metadata: 'basic' })
    const info = await sharp(output.bytes).metadata()
    expect(info.exif?.includes('Owner')).toBe(true)
    expect(info.exif?.includes('+05:30')).toBe(true)
    expect(info.xmp?.includes('Zoë')).toBe(true)
    expect(info.xmp?.includes('Desk')).toBe(true)
    expect(Buffer.from(output.bytes).includes('private')).toBe(false)
  })
  it.each<[string, Pick<ConvertRecipe, 'metadata' | 'color'>[], number]>([
    ['none and defaults', [{ metadata: 'none' }, {}, { color: 'srgb', metadata: 'none' }], 1],
    ['basic in one format', [{ metadata: 'basic' }, { metadata: 'basic' }], 1],
    ['basic and none', [{ metadata: 'basic' }, {}, { metadata: 'basic' }, {}], 2],
  ])('decodes once for outputs that can share: %s', async (_name, policies, decodes) => {
    const input = await tagged()
    let opened = 0
    const counted: ImageCodec = {
      ...jpegCodec,
      async createDecoder(...args) {
        opened++
        if (!jpegCodec.createDecoder) throw new Error('No decoder')
        return jpegCodec.createDecoder(...args)
      },
    }
    const recipes = policies.map((policy, i) => [
      `size${i}`,
      { format: 'webp' as const, width: 12 - i, ...policy },
    ])
    const files = await convertMany(input, Object.fromEntries(recipes), { codecs: [counted] })
    expect(opened).toBe(decodes)
    for (const [i, policy] of policies.entries()) {
      const file = files[`size${i}`]
      if (!file) throw new Error('Missing output')
      expect((await readXmp(file.bytes))?.includes('Zoë') ?? false).toBe(
        policy.metadata === 'basic',
      )
      const single = await convert(input, file.recipe)
      expect(Buffer.compare(single.bytes, file.bytes)).toBe(0)
      expect(file.changes).toEqual(single.changes)
    }
  })
  it('does not copy a duplicate or malformed XMP field', async () => {
    const input = await source()
      .withExif({ IFD0: { Make: 'Camera' } })
      .withXmp(xmp.replace('p:City', 'p:Credit'))
      .png()
      .toBuffer()
    const result = await convert(input, { metadata: 'basic', format: 'webp' }, { verify: true })
    expect(await readXmp(result.bytes)).toBeUndefined()
    expect((await sharp(result.bytes).metadata()).exif?.includes('Camera')).toBe(true)
    expect(result.report).toContain('The camera tags are damaged')
    expect(
      await readXmp((await convert(input, { metadata: 'none', format: 'webp' })).bytes),
    ).toBeUndefined()
  })
})

describe('RGB profile on upload', () => {
  it('returns an untagged original for explicit sRGB', async () => {
    const input = await source().jpeg().toBuffer()
    const result = await convert(input, { accept: ['jpeg'], color: 'srgb' })
    expect(result.unchanged).toBe(true)
    expect(result.recipe.color).toBe('srgb')
    expect(Buffer.compare(input, result.bytes)).toBe(0)
  })
  it.each(['jpeg', 'png', 'webp'] as const)(
    'converts an accepted %s with a P3 profile only for explicit sRGB',
    async (format) => {
      const input = await source().withIccProfile('p3').toFormat(format).toBuffer()
      const kept = await convert(input, { accept: [format] }, { verify: true })
      expect(kept.unchanged).toBe(true)
      const recipe = { accept: [format], color: 'srgb' } as const
      const options = { describe: true, verify: true }
      const plan = await explainConvert(input, recipe, options)
      const made = await convert(input, recipe, options)
      expect(made.unchanged).toBe(false)
      expect(plan.unchanged).toBe(false)
      expect((await sharp(made.bytes).metadata()).icc).toBeUndefined()
      expect(made.changes.map((c) => c.code)).toContain('COLOR_CONVERTED')
      const again = await convert(made.bytes, recipe, options)
      expect(again.unchanged).toBe(true)
      expect(again.checks?.find((c) => c.name === 'color')).toMatchObject({ expected: 'srgb' })
    },
  )
  it('isolates policies in either order and replays the requested space', async () => {
    const input = await source().withIccProfile('p3').withXmp(xmp).png().toBuffer()
    const profile = (await sharp(input).metadata()).icc
    expect(profile).toBeDefined()
    const keep = { format: 'png', width: 7, color: 'keep', metadata: 'none' } as const
    const other = { format: 'png', width: 7, color: 'srgb', metadata: 'basic' } as const
    for (const group of [
      { keep, other },
      { other, keep },
    ]) {
      const pair = await convertMany(input, group)
      expect((await sharp(pair.keep.bytes).metadata()).icc).toEqual(profile)
      expect((await sharp(pair.other.bytes).metadata()).icc).toBeUndefined()
      expect(await readXmp(pair.keep.bytes)).toBeUndefined()
      expect(await readXmp(pair.other.bytes)).toContain('Zoë')
      for (const item of [pair.keep, pair.other]) {
        expect(Buffer.compare((await convert(input, item.recipe)).bytes, item.bytes)).toBe(0)
      }
    }
  })
  it('keeps RGB16 and the profile together', async () => {
    const input = await source().toColourspace('rgb16').withIccProfile('p3').png().toBuffer()
    const { bytes } = await convert(input, { format: 'png', color: 'keep' })
    const info = await sharp(bytes).metadata()
    expect(info.bitsPerSample).toBe(16)
    expect(info.icc).toEqual((await sharp(input).metadata()).icc)
    const samples = (b: Uint8Array) =>
      sharp(b, { ignoreIcc: true }).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer()
    expect(await samples(bytes)).toEqual(await samples(input))
  })
  it('maps a background from sRGB before filling a P3 picture', async () => {
    const input = await sharp({
      create: { width: 4, height: 3, channels: 4, background: '#00000000' },
    })
      .withIccProfile('p3')
      .png()
      .toBuffer()
    const result = await convert(input, { format: 'png', color: 'keep', background: '#ce5b24' })
    const rgb = await sharp(result.bytes).raw().toBuffer()
    for (const [i, v] of [206, 91, 36].entries())
      expect(Math.abs((rgb[i] ?? 0) - v)).toBeLessThanOrEqual(2)
    expect(result.changes.map((c) => c.code)).toContain('ALPHA_FLATTENED')
  })
  it('refuses named GIF and leaves untagged RGB untagged', async () => {
    const input = await source().withIccProfile('p3').jpeg().toBuffer()
    await expect(convert(input, { format: 'gif', color: 'keep' })).rejects.toThrow(/srgb/)
    const plain = await convert(await source().png().toBuffer(), { format: 'jpeg', color: 'keep' })
    expect((await sharp(plain.bytes).metadata()).icc).toBeUndefined()
  })
})

it('rebuilds an accepted file with a comment after the scan', async () => {
  const jpeg = await source().jpeg().toBuffer()
  const comment = Buffer.concat([Buffer.from([255, 254, 0, 9]), Buffer.from('private')])
  const input = Buffer.concat([jpeg.subarray(0, -2), comment, jpeg.subarray(-2)])
  await expect(convert(input, { accept: ['jpeg'], metadata: 'none' })).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
  const output = await convert(input, {
    accept: ['jpeg'],
    metadata: 'none',
    tolerantDecoding: 'partial',
  })
  expect(output.unchanged).toBe(false)
  expect(Buffer.from(output.bytes).includes('private')).toBe(false)
})

it('strips XMP from an accepted animation and retains both frames', async () => {
  const frames = [await source().png().toBuffer(), await source().negate().png().toBuffer()]
  const b = await sharp(frames, { join: { animated: true } })
    .withXmp(xmp)
    .webp({ lossless: true, delay: [100, 100] })
    .toBuffer()
  expect((await sharp(b).metadata()).xmp).toBeDefined()
  const result = await convert(b, {
    accept: ['webp'],
    metadata: 'none',
    color: 'keep',
    maxBytes: 4096,
  })
  const info = await sharp(result.bytes, { animated: true }).metadata()
  expect(info.pages).toBe(2)
  expect(info.xmp).toBeUndefined()
})

it('limits creators and Unicode text and drops an impossible capture date', async () => {
  const list = Array.from({ length: 10 }, (_, i) => `<rdf:li>Person ${i}</rdf:li>`).join('')
  const packet = xmp
    .replace(/<rdf:Seq>.*<\/rdf:Seq>/u, `<rdf:Seq>${list}</rdf:Seq>`)
    .replace('Studio &amp; Co', '🌐'.repeat(300))
    .replace('p:City', 'p:DateCreated="2025-02-29T06:03:02Z" p:City')
  const b = await source().withXmp(packet).webp().toBuffer()
  const { bytes } = await convert(b, { format: 'jpeg', metadata: 'basic' })
  const xml = await readXmp(bytes)
  expect(xml).toContain('Person 7')
  expect(xml).not.toContain('Person 8')
  expect(xml?.match(/🌐/gu)).toHaveLength(256)
  expect((await sharp(bytes).metadata()).exif?.includes('2025')).not.toBe(true)
})

it('checks the ICC header even when the original JPEG would fit', async () => {
  const b = await source().withIccProfile('p3').jpeg().toBuffer()
  const index = b.indexOf('acsp')
  expect(index).toBeGreaterThan(0)
  b[index] = 0
  const result = await convert(
    b,
    { accept: ['jpeg'], color: 'keep', tolerantDecoding: 'partial' },
    { verify: true },
  )
  expect(result.unchanged).toBe(false)
  expect(result.recipe.color).toBe('srgb')
  expect(result.report).toContain('damaged')
})

it('charges metadata on cached quality trials and keeps the profile with it', async () => {
  const input = await source().withIccProfile('p3').withXmp(xmp).png().toBuffer()
  const recipe = { format: 'jpeg', quality: 95, metadata: 'basic', color: 'keep' } as const
  const high = await convert(input, recipe)
  const result = await convert(input, { ...recipe, maxBytes: high.size - 1 })
  expect(result.size).toBeLessThan(high.size)
  expect(await readXmp(result.bytes)).toContain('Zoë')
  expect((await sharp(result.bytes).metadata()).icc).toEqual((await sharp(input).metadata()).icc)
  expect(Buffer.compare((await convert(input, result.recipe)).bytes, result.bytes)).toBe(0)
})

describe('one recipe for every upload', () => {
  const recipe = { format: 'png', metadata: 'basic', color: 'keep' } as const
  it.each([
    ['CMYK', () => source().toColourspace('cmyk').jpeg().toBuffer()],
    [
      'animation',
      async () =>
        sharp([await source().png().toBuffer(), await source().negate().png().toBuffer()], {
          join: { animated: true },
        })
          .gif()
          .toBuffer(),
    ],
    ['values', async () => npyFile(3, Float32Array.of(1, 2, 3, 4, 5, 6))],
  ] as const)('reports the reason for showing %s in sRGB', async (name, make) => {
    const bytes = await make()
    for (const describe of [false, true]) {
      const result = await convert(bytes, recipe, { describe, verify: true })
      expect(result.recipe.color).toBe('srgb')
      expect(result.changes.filter((c) => c.code === 'COLOR_CONVERTED')).toHaveLength(1)
      expect(result.changes).toContainEqual(
        expect.objectContaining({
          code: 'COLOR_CONVERTED',
          loss: 'color',
          because: 'color',
          message: expect.stringContaining(name),
        }),
      )
      if (name !== 'CMYK') expect(result.changes.map((c) => c.code)).toContain('METADATA_DROPPED')
      expect(Buffer.compare((await convert(bytes, result.recipe)).bytes, result.bytes)).toBe(0)
      expect(recipe.color).toBe('keep')
    }
  })
  it.each(['tiff', 'avif', 'png'] as const)(
    'keeps the RGB profile from %s for JPEG',
    async (format) => {
      const photo = source().flatten().withIccProfile('p3')
      const bytes = await (format === 'png'
        ? photo.toColourspace('rgb16').png()
        : format === 'tiff'
          ? photo.tiff({ compression: 'none' })
          : photo.avif()
      ).toBuffer()
      const input = await sharp(bytes).metadata()
      expect(input.icc).toBeDefined()
      const result = await convert(bytes, { ...recipe, format: 'jpeg' }, { verify: true })
      expect(result.recipe.color).toBe('keep')
      expect((await sharp(result.bytes).metadata()).icc).toEqual(input.icc)
    },
  )
  it('writes a profile for numbered Display P3 AVIF', async () => {
    const input = Buffer.from(
      (await convert(await source().flatten().png().toBuffer(), { format: 'avif' })).bytes,
    )
    const index = input.indexOf('nclx')
    expect(index).toBeGreaterThan(0)
    input.writeUInt16BE(12, index + 4)
    input.writeUInt16BE(13, index + 6)
    const result = await convert(input, recipe, { verify: true })
    expect(result.recipe.color).toBe('keep')
    expect(
      (await sharp(result.bytes).metadata()).icc?.includes(
        Buffer.from('Display P3', 'utf16le').swap16(),
      ),
    ).toBe(true)
  })
  it('keeps the selected fields of the TIFF picture', async () => {
    // One little-endian RGB strip, a camera directory and a separate capture time.
    const input = Buffer.alloc(320)
    input.write('II')
    input.writeUInt16LE(42, 2)
    input.writeUInt32LE(8, 4)
    const entry = (offset: number, tag: number, type: number, count: number, value: number) => {
      input.writeUInt16LE(tag, offset)
      input.writeUInt16LE(type, offset + 2)
      input.writeUInt32LE(count, offset + 4)
      input.writeUInt32LE(value, offset + 8)
    }
    const fields = [
      [256, 4, 1, 1],
      [257, 4, 1, 1],
      [258, 3, 3, 220],
      [259, 3, 1, 1],
      [262, 3, 1, 2],
      [271, 2, 7, 230],
      [272, 2, 6, 240],
      [273, 4, 1, 310],
      [277, 3, 1, 3],
      [278, 4, 1, 1],
      [279, 4, 1, 3],
      [315, 2, 6, 250],
      [33432, 2, 6, 260],
      [34665, 4, 1, 190],
    ] as const
    input.writeUInt16LE(fields.length, 8)
    for (const [i, [tag, type, count, value]] of fields.entries())
      entry(10 + i * 12, tag, type, count, value)
    input.writeUInt16LE(1, 190)
    entry(192, 36867, 2, 20, 270)
    input.set([8, 0, 8, 0, 8, 0], 220)
    input.write('Camera', 230)
    input.write('First', 240)
    input.write('Maker', 250)
    input.write('Owner', 260)
    input.write('2024:02:29 12:11:10', 270)
    const result = await convert(input, recipe, { verify: true })
    const { exif } = await sharp(result.bytes).metadata()
    for (const value of ['Camera', 'First', 'Maker', 'Owner', '2024:02:29 12:11:10'])
      expect(exif?.includes(value), value).toBe(true)
  })
})

it('leaves out damaged EXIF text and keeps independent fields', async () => {
  const b = await tagged()
  const at = b.indexOf('Camera\0')
  expect(at).toBeGreaterThan(0)
  b[at + 6] = 1
  const result = await convert(b, { format: 'jpeg', metadata: 'basic' }, { verify: true })
  const { exif } = await sharp(result.bytes).metadata()
  expect(exif?.includes('Camera')).toBe(false)
  expect(exif?.includes('One')).toBe(true)
  expect(result.report).toContain('The camera tags are damaged')
})
