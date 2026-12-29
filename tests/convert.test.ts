import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Writable } from 'node:stream'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { run as replay } from '../src/blocks/node.ts'
import { answered, refused } from '../src/cli/answer.ts'
import type { CommandHost } from '../src/cli/host.ts'
import { nodeHost } from '../src/cli/node-host.ts'
import { allCodecs } from '../src/codec-entries/all.ts'
import { experimentalHeicCodec } from '../src/codec-entries/experimental/heic.ts'
import { chooseImage } from '../src/convert/choice.ts'
import { convertCommand } from '../src/convert/cli.ts'
import { convertWith } from '../src/convert/command.ts'
import * as descriptions from '../src/convert/describe.ts'
import { convert as convertPortable } from '../src/convert/index.ts'
import {
  ChoiceError,
  type ConvertRecipe,
  convert,
  convertMany,
  explainConvert,
  explainConvertMany,
} from '../src/convert/node.ts'
import { checkRecipe } from '../src/convert/recipe.ts'
import { ImageError } from '../src/errors.ts'
import { createImageLibrary } from '../src/index.ts'
import { discover } from '../src/inspect/discover.ts'
import { inspect } from '../src/inspect/index.ts'
import { type Session, withInput } from '../src/inspect/inspect.ts'
import { localInput } from '../src/inspect/node-input.ts'
import { nodeSink } from '../src/node-streams.ts'
import type { ImageSink } from '../src/sink.ts'
import { webSink } from '../src/streams.ts'
import { rasterizeSvg } from '../src/svg/index.ts'
import { heifSequence } from './fixtures/heif-sequence.ts'
import { tiff } from './support/programs/files.ts'
import { readTiff } from './support/programs/read-values.ts'

const images = createImageLibrary(allCodecs)
const lif = 'tests/fixtures/scientific-containers/stack.lif'
const [width, height] = [120, 80]

/** Smooth color with noise, so it compresses like a photo. The same pixels every time. */
function photoPixels(channels: 3 | 4) {
  const data = new Uint8Array(width * height * channels)
  let seed = 7
  for (let i = 0; i < width * height; i++) {
    const x = i % width
    const y = Math.floor(i / width)
    for (let c = 0; c < 3; c++) {
      seed = (seed * 48271) % 2147483647
      data[i * channels + c] =
        110 + 70 * Math.sin((x + 9 * c) / 14) * Math.cos(y / 11) + 40 * (seed / 2147483647)
    }
    if (channels === 4) data[i * channels + 3] = Math.min(255, x * 3)
  }
  return data
}
const raw = (channels: 3 | 4) => sharp(photoPixels(channels), { raw: { width, height, channels } })
const gps = { IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '44/1 27/1 0/1' } }

/** Flat areas with sharp edges, like a window with text. */
const screenshot = () =>
  sharp({ create: { width, height, channels: 3, background: '#f4f4f4' } })
    .composite([
      {
        input: { create: { width: 70, height: 6, channels: 3, background: '#202020' } },
        top: 9,
        left: 8,
      },
      {
        input: { create: { width: 40, height: 30, channels: 3, background: '#3060c0' } },
        top: 30,
        left: 20,
      },
    ])
    .png()
    .toBuffer()

// Comparing long arrays item by item is slow.
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0
const codes = ({ changes }: { changes: readonly { code: string }[] }) =>
  changes.map(({ code }) => code)
const failure = async (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error: unknown) => (error instanceof Error ? error : undefined),
  )

const files: Record<'jpeg' | 'turned' | 'clear' | 'screen' | 'gps', Uint8Array> = {
  jpeg: new Uint8Array(),
  turned: new Uint8Array(),
  clear: new Uint8Array(),
  screen: new Uint8Array(),
  gps: new Uint8Array(),
}
beforeAll(async () => {
  files.jpeg = await raw(3).jpeg({ quality: 92 }).toBuffer()
  files.turned = await raw(3).withMetadata({ orientation: 6 }).jpeg({ quality: 92 }).toBuffer()
  files.clear = await raw(4).png().toBuffer()
  files.screen = await screenshot()
  files.gps = await raw(3).withExif(gps).jpeg({ quality: 92 }).toBuffer()
})

describe('convert recipe', () => {
  it('suggests the closest option before opening the input', async () => {
    const options = { name: 'photo.png', reder: 'png' }
    await expect(convertPortable(new Uint8Array(), { format: 'png' }, options)).rejects.toThrow(
      'Valid options: reader, name, companions, limits, signal, codecs, describe, verify, inputBytes, memoryBudget, maxManagedBytes, sink.',
    )
    await expect(explainConvert(files.jpeg, { format: 'png' }, options)).rejects.toThrow(
      'Valid options: reader, name, companions, limits, signal, codecs, describe, verify, inputBytes, memoryBudget, maxManagedBytes, destination.',
    )
    await expect(convertMany(files.jpeg, { one: { format: 'png' } }, options)).rejects.toThrow(
      'Valid options: reader, name, companions, limits, signal, codecs, describe, verify, inputBytes, memoryBudget, maxManagedBytes.',
    )
  })

  it.each<[unknown, RegExp]>([
    [undefined, /Pass a recipe object/u],
    [{}, /Set "format", or set "accept"/u],
    [{ format: 'webp', maxWidth: 9 }, /"maxWidth"\. Use "width"/u],
    [{ format: 'webp', colormap: 'magma' }, /Use "palette"/u],
    [{ format: 'png', metadata: 'all' }, /keepExif\(\).*createImageLibrary/u],
    [{ format: 'png', metadata: 'safe' }, /"none", "basic"/u],
    [{ format: 'png', color: 'p3' }, /"srgb", "keep"/u],
    [{ format: 'png', describe: true }, /third argument/u],
    [{ format: 'webp', level: 1 }, /There is no "level"/u],
    [{ format: 'webp', limits: {} }, /Pass it in the third argument/u],
    [{ format: 'webp', wobble: 1 }, /Valid fields: version, dataset/u],
    [{ format: 'jpg' }, /"format" is "jpg"\. Use "jpeg"/u],
    [{ format: 'webp', width: 10.5 }, /"width" is 10\.5\. Use a whole number of at least 1/u],
    [{ format: 'webp', width: 10, fit: 'cover' }, /needs both "width" and "height"/u],
    [{ format: 'webp', quality: 80, lossless: true }, /"quality" or "lossless", not both/u],
    [{ format: 'png', quality: 80 }, /"png" has no "quality" setting/u],
    [{ format: 'jpeg', lossless: true }, /"jpeg" has no "lossless" setting/u],
    [{ format: 'jpeg', accept: ['png'] }, /"format" or "accept", not both/u],
    [{ format: 'npy', palette: 'magma' }, /keeps the values of the file/u],
    [{ format: 'png', range: [5, 1] }, /Set "range" to/u],
    [{ format: 'png', version: 2 }, /Recipe version 2 is not supported/u],
  ])('explains %j', (recipe, message) => {
    expect(() => checkRecipe(recipe)).toThrow(message)
  })

  it('checks the upload fields and points to the corresponding policy', () => {
    for (const metadata of ['none', 'basic'])
      for (const color of ['keep', 'srgb']) {
        const recipe = { format: 'png', metadata, color }
        expect(checkRecipe(recipe)).toStrictEqual(recipe)
      }
    for (const name of ['exif', 'keepExif', 'strip', 'gps'])
      expect(() => checkRecipe({ [name]: true })).toThrow('Use "metadata".')
    for (const name of ['icc', 'profile', 'colorSpace'])
      expect(() => checkRecipe({ [name]: true })).toThrow('Use "color".')
  })

  it('checks upload options before opening a file or writing to a sink', async () => {
    const recipe = { format: 'png' } as const
    for (const key of ['describe', 'verify']) {
      const options = { name: 'file', [key]: 'yes' }
      await expect(convert(new Uint8Array(), recipe, options)).rejects.toThrow(
        `"${key}" to true or false`,
      )
    }
    const sink = { write: vi.fn(), close: vi.fn(), abort: vi.fn() }
    await expect(convert(files.jpeg, recipe, { sink, verify: true })).rejects.toThrow(
      /collect.*sink/u,
    )
    expect(sink.write).not.toHaveBeenCalled()
    expect(sink.abort).toHaveBeenCalledOnce()
    expect(await convert(files.jpeg, recipe, { describe: false, verify: false })).toEqual(
      await convert(files.jpeg, recipe),
    )
  })

  it('drops fields set to undefined and copies the rest', () => {
    const recipe = { format: 'webp', width: undefined, at: { z: 1 } }
    const checked = checkRecipe(recipe)
    expect(checked).toStrictEqual({ format: 'webp', at: { z: 1 } })
    expect(checked.at).not.toBe(recipe.at)
  })
})

describe('describe an upload', () => {
  const detail = { describe: true }
  const png = { format: 'png' } as const
  function marker(code: number, bytes: Uint8Array) {
    const length = bytes.length + 2
    return Buffer.concat([Buffer.from([255, code, length >>> 8, length & 255]), bytes])
  }
  const xmp = (fields: string) =>
    marker(225, Buffer.from(`http://ns.adobe.com/xap/1.0/\0<d ${fields}/>`))
  const insert = (...markers: Uint8Array[]) =>
    Buffer.concat([files.jpeg.subarray(0, 2), ...markers, files.jpeg.subarray(2)])

  it('compares declarations even on passthrough and never returns the file name', async () => {
    for (const ext of ['JPG', 'jpe', 'JFIF', 'pjpeg']) {
      const file = new File([Uint8Array.from(files.jpeg)], `secret.${ext}`, { type: 'image/pjpeg' })
      const r = await convert(file, { accept: ['jpeg'] }, detail)
      expect(r.unchanged).toBe(true)
      expect(r.source?.declared).toEqual({
        nameMatches: true,
        mimeTypeMatches: true,
        mimeType: 'image/pjpeg',
      })
      expect(r.changes).toEqual([])
    }
    const r = await convert(
      new Blob([Uint8Array.from(files.jpeg)], { type: 'image/png; private=secret' }),
      { accept: ['jpeg'] },
      { ...detail, name: 'secret.png' },
    )
    expect(same(r.bytes, files.jpeg)).toBe(true)
    expect(r.source?.declared).toEqual({
      nameMatches: false,
      mimeTypeMatches: false,
      mimeType: 'image/png',
    })
    expect(codes(r)).toEqual(['TYPE_MISMATCH'])
    expect(JSON.stringify([r.source, r.report, r.changes])).not.toContain('secret')
  })

  it('keeps stored and upright sizes and distinguishes a coordinate pair from a pointer', async () => {
    const r = await explainConvert(files.turned, png, detail)
    expect(r.source).toMatchObject({
      width: height,
      height: width,
      orientation: 6,
      stored: { width, height },
      format: 'jpeg',
      bitDepth: 8,
    })
    expect((await explainConvert(files.gps, png, detail)).source?.metadata).not.toContain(
      'position',
    )
    const tagged = await raw(3)
      .withExif({ IFD3: { ...gps.IFD3, GPSLongitudeRef: 'E', GPSLongitude: '111/1 0/1 0/1' } })
      .jpeg()
      .toBuffer()
    expect((await explainConvert(tagged, png, detail)).source?.metadata).toContain('position')
  })

  it('keeps the sRGB chunk when replaying a resized photo as PNG', async () => {
    const bytes = await raw(3).withIccProfile('p3').png().toBuffer()
    const out = await convert(bytes, { format: 'png', width: 37 })
    if (!out.program) throw Error('Missing program')
    const { picture } = await replay(bytes, out.program).results()
    expect(Buffer.from(out.bytes).includes('sRGB')).toBe(true)
    expect(picture?.bytes).toEqual(out.bytes)
  })

  it('reports a change of gamut separately from leaving out the profile', async () => {
    const bytes = await raw(3).withIccProfile('p3').png().toBuffer()
    const r = await convert(bytes, png, detail)
    expect(r.source?.color?.profile).toBe('sP3C')
    expect(codes(r)).toEqual(expect.arrayContaining(['COLOR_CONVERTED', 'METADATA_DROPPED']))
  })

  it('predicts alpha loss and uses the actual settings of each output', async () => {
    const recipe = { format: 'jpeg', width: 40, quality: 69 } as const
    const p = await explainConvert(files.clear, recipe, detail)
    expect(p.changes).toContainEqual(
      expect.objectContaining({ code: 'ALPHA_FLATTENED', possible: true }),
    )
    const { small, large } = await convertMany(files.clear, { small: recipe, large: png }, detail)
    expect(small.source).toEqual(p.source)
    expect(small.changes).toContainEqual(
      expect.objectContaining({
        code: 'RESIZED',
        from: { width, height },
        to: { width: 40, height: 27 },
        because: 'width',
      }),
    )
    expect(small.changes).toContainEqual(
      expect.objectContaining({
        code: 'LOSSY_ENCODING',
        to: { format: 'jpeg', quality: 69, lossless: false },
      }),
    )
    expect(codes(small)).toContain('ALPHA_FLATTENED')
    expect(large.changes).toEqual([])
    expect(same(small.bytes, (await convert(files.clear, recipe)).bytes)).toBe(true)
  })

  it('reports a resize only for a real crop or a change of size', async () => {
    const region = { x: 0, y: 0, width, height }
    const full = { ...png, region }
    expect(codes(await explainConvert(files.jpeg, full, detail))).not.toContain('RESIZED')
    expect(codes(await convert(files.jpeg, full, detail))).not.toContain('RESIZED')
    const cropped = {
      ...full,
      region: { ...region, width: 60 },
      width,
      height,
      fit: 'contain',
    } as const
    const result = await convert(files.jpeg, cropped, detail)
    expect(result.changes).toContainEqual(
      expect.objectContaining({
        code: 'RESIZED',
        because: 'region',
        message: expect.stringContaining('60 x 80'),
      }),
    )
    const plan = await explainConvert(files.jpeg, { ...full, width: 20, maxPixels: 100000 }, detail)
    expect(plan.changes).toContainEqual(
      expect.objectContaining({ code: 'RESIZED', because: 'width' }),
    )
  })

  it('only plans the size and quality trials the encoder can run', async () => {
    const fixed = { ...png, width, height, fit: 'fill', maxBytes: 100000 } as const
    const lossless = await explainConvert(files.jpeg, fixed, detail)
    expect(codes(lossless)).not.toContain('RESIZED')
    expect(codes(lossless)).not.toContain('QUALITY_CHOSEN')
    const jpeg = await explainConvert(
      files.jpeg,
      { ...fixed, format: 'jpeg', maxBase64Bytes: 8000 },
      detail,
    )
    expect(codes(jpeg)).not.toContain('RESIZED')
    expect(jpeg.changes).toContainEqual(
      expect.objectContaining({
        code: 'QUALITY_CHOSEN',
        because: 'maxBase64Bytes',
        possible: true,
      }),
    )
    const tiny = await explainConvert(files.jpeg, { ...png, width: 20, maxBytes: 100000 }, detail)
    expect(codes(tiny)).not.toContain('QUALITY_CHOSEN')
    expect(tiny.changes.find((c) => c.code === 'RESIZED')?.possible).toBeUndefined()
  })

  it('checks motion offsets and skips marker bytes inside comments', async () => {
    const film = Buffer.from([0, 0, 0, 16, ...Buffer.from('ftypisom'), 0, 0, 0, 0])
    const comment = marker(254, Uint8Array.of(255, 217, 255, 216))
    const tagged = async (fields: string) =>
      explainConvert(Buffer.concat([insert(comment, xmp(fields)), film]), png, detail)
    const camera = 'xmlns:c="http://ns.google.com/photos/1.0/camera/" c:MicroVideo="1"'
    const a = await tagged(`${camera} c:MicroVideoOffset="16"`)
    expect(a.source?.parts).toEqual(['motion'])
    expect(a.source?.metadata).toContain('comment')
    expect(codes(a)).toContain('MOTION_DROPPED')
    const modern = await tagged(
      'xmlns:i="http://ns.google.com/photos/1.0/container/item/" i:Semantic="MotionPhoto" i:Mime="video/mp4" i:Length="16"',
    )
    expect(modern.source?.parts).toEqual(['motion'])
    const b = await tagged(`${camera} c:MicroVideoOffset="99999999"`)
    expect(b.source?.parts).toEqual(['trailing-data'])
    expect(b.source?.unchecked).toBeDefined()
    expect(codes(b)).not.toContain('MOTION_DROPPED')
    const large = Buffer.concat([
      insert(
        xmp(`${camera} c:MicroVideoOffset="16"`),
        ...Array.from({ length: 5 }, () => marker(254, Buffer.alloc(60_000))),
      ),
      film,
    ])
    const remote = {
      size: large.length,
      async read(at: number, length: number) {
        return large.subarray(at, at + length)
      },
    }
    expect((await explainConvert(remote, png, detail)).source?.parts).toEqual(['motion'])
  })

  it('lists GDepth without its encoded samples', async () => {
    const data = Buffer.from(files.jpeg).toString('base64')
    const fields = `xmlns:g="http://ns.google.com/photos/1.0/depthmap/" g:Mime="image/jpeg" g:Data="${data}"`
    const bytes = insert(xmp(fields))
    const r = await explainConvert(bytes, png, detail)
    expect(r.source?.pictures[1]).toEqual({ role: 'depth', width, height })
    expect(JSON.stringify(r)).not.toContain(data)
    const id = 'A'.repeat(32)
    const packet = Buffer.from(`<d ${fields}/>`)
    const link = xmp(`xmlns:n="http://ns.adobe.com/xmp/note/" n:HasExtendedXMP="${id}"`)
    function part(start: number, end: number) {
      const header = Buffer.alloc(8)
      header.writeUInt32BE(packet.length)
      header.writeUInt32BE(start, 4)
      return marker(
        225,
        Buffer.concat([
          Buffer.from(`http://ns.adobe.com/xmp/extension/\0${id}`),
          header,
          packet.subarray(start, end),
        ]),
      )
    }
    const first = part(0, 24)
    const split = insert(link, first, part(24, packet.length))
    expect((await explainConvert(split, png, detail)).source?.pictures[1]).toEqual({
      role: 'depth',
      width,
      height,
    })
    expect((await explainConvert(insert(link, first), png, detail)).source?.unchecked).toContain(
      'Extended XMP',
    )
  })

  function mpf(second: Uint8Array) {
    const table = Buffer.alloc(74)
    table.write('MPF\0MM')
    table.writeUInt16BE(42, 6)
    table.writeUInt32BE(8, 8)
    table.writeUInt16BE(2, 12)
    table.set([176, 1, 0, 4, 0, 0, 0, 1, 0, 0, 0, 2, 176, 2, 0, 7, 0, 0, 0, 32, 0, 0, 0, 38], 14)
    const size = files.jpeg.length + table.length + 4
    table.writeUInt32BE(size, 46)
    table.writeUInt32BE(second.length, 62)
    table.writeUInt32BE(size - 10, 66)
    const data = Buffer.concat([insert(marker(226, table)), second])
    return { data, size }
  }

  it('takes the main picture and the first displayed frame for a still', async () => {
    const red = await sharp({ create: { width: 8, height: 4, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
    const cyan = await sharp(red).negate().png().toBuffer()
    const pair = () => sharp([red, cyan], { join: { animated: true } })
    const small = await sharp(red).jpeg().toBuffer()
    const gain = xmp('xmlns:g="http://ns.adobe.com/hdr-gain-map/1.0/" g:Version="1.0"')
    const depth = xmp(
      `xmlns:g="http://ns.google.com/photos/1.0/depthmap/" g:Mime="image/png" g:Data="${red.toString('base64')}"`,
    )
    const corpus = 'benchmark/corpus/files/'
    const avif = `${corpus}avif/`
    const phone = `${corpus}iphone12-greyhounds-4032x3024.heic`
    const thumbnails = await readFile(`${avif}ms-thumbnail-roles.avif`)
    // List the thumbnail first. The primary item ID and all offsets stay the same.
    const start = thumbnails.indexOf('infe') - 4
    const length = thumbnails.readUInt32BE(start)
    expect(thumbnails.readUInt32BE(start + length)).toBe(length)
    const first = Buffer.from(thumbnails.subarray(start, start + length))
    thumbnails.copyWithin(start, start + length, start + 2 * length)
    thumbnails.set(first, start + length)
    const pyramid = await sharp(red)
      .resize(260, 130)
      .tiff({ tile: true, pyramid: true, compression: 'none' })
      .toBuffer()
    const options = { describe: true, codecs: [experimentalHeicCodec] }
    // Several accepted formats ask for a still. Only PNG can win against GIF.
    const still = { accept: ['png', 'gif'], region: { x: 0, y: 0, width: 1, height: 1 } } as const
    const pixel = async (bytes: Uint8Array) => [
      ...(await sharp(bytes).ensureAlpha().raw().toBuffer()),
    ]
    const jpeg = await pixel((await convert(files.jpeg, still)).bytes)
    const redPixel = [255, 0, 0, 255]
    for (const [name, input, w, h, frames, companion, expected] of [
      ['JPEG MPF', mpf(small).data, width, height, 1, 'other', jpeg],
      [
        'JPEG gain map',
        mpf(Buffer.concat([small.subarray(0, 2), gain, small.subarray(2)])).data,
        width,
        height,
        1,
        'gain-map',
        jpeg,
      ],
      ['JPEG depth', insert(depth), width, height, 1, 'depth', jpeg],
      [
        'HEIC grid with thumbnail and primary item 49',
        phone,
        3024,
        4032,
        1,
        'preview',
        [179, 180, 182, 255],
      ],
      [
        'HEIC sequence with white poster',
        heifSequence({ withPoster: true, thumbnail: true }),
        32,
        32,
        2,
        undefined,
        [0, 0, 0, 255],
      ],
      [
        'AVIF with thumbnail listed first',
        thumbnails,
        1280,
        720,
        1,
        'preview',
        [158, 223, 211, 255],
      ],
      [
        'AVIF grid',
        `${avif}libavif-color-grid-alpha-items-80x80.avif`,
        80,
        80,
        1,
        'alpha',
        [0, 0, 0, 0],
      ],
      [
        'AVIF sequence',
        `${avif}colors-animated-8bpc-alpha-exif-xmp.avif`,
        150,
        150,
        5,
        'alpha',
        [0, 0, 0, 128],
      ],
      [
        'TIFF pages',
        await pair().tiff({ compression: 'none' }).toBuffer(),
        8,
        4,
        1,
        'other',
        redPixel,
      ],
      ['TIFF pyramid', pyramid, 260, 130, 1, 'preview', redPixel],
      ['ICO', `${corpus}ico-mixed-16-32-256.ico`, 256, 256, 1, 'preview', [0, 0, 0, 0]],
      [
        'PSD',
        'tests/fixtures/psd/transparentbg-gimp.psd',
        40,
        40,
        1,
        'layer',
        [255, 255, 255, 255],
      ],
      [
        'APNG with gray poster',
        'tests/fixtures/apng/valid/default_separate.png',
        4,
        4,
        2,
        'preview',
        redPixel,
      ],
      ['GIF', await pair().gif().toBuffer(), 8, 4, 2, undefined, redPixel],
      ['WebP', await pair().webp({ lossless: true }).toBuffer(), 8, 4, 2, undefined, redPixel],
      [
        'JPEG XL',
        'tests/fixtures/jpegxl/m6-preview/embedded-preview.jxl',
        43,
        35,
        1,
        'preview',
        [35, 73, 125, 255],
      ],
    ] as const) {
      const result = await convert(input, still, options)
      expect(result.source, name).toMatchObject({ width: w, height: h, frames })
      expect(result.source?.pictures[0]?.role, name).toBe('main')
      expect(result.source?.pictures[1]?.role, name).toBe(companion)
      expect(await pixel(result.bytes), name).toEqual(expected)
      if (frames > 1) expect(result.recipe.frame, name).toBe(0)
    }
  })

  it('requires evidence for each MPF role and ignores a damaged range', async () => {
    const apple = xmp(
      'xmlns:a="http://ns.apple.com/pixeldatainfo/1.0/" a:AuxiliaryImageType="urn:com:apple:photo:2020:aux:hdrgainmap"',
    )
    for (const [second, role] of [
      [files.jpeg, 'other'],
      [insert(apple), 'gain-map'],
    ] as const) {
      const { data, size } = mpf(second)
      const r = await explainConvert(data, png, detail)
      expect(r.source?.pictures).toEqual([
        { role: 'main', width, height, range: [0, size] },
        { role, width, height, range: [size, data.length] },
      ])
      data.writeUInt32BE(0xffffffff, 72)
      const bad = await convert(data, png, detail)
      expect(bad.source?.unchecked).toBeDefined()
      expect(bad.source?.pictures).toHaveLength(1)
      expect(same(bad.bytes, (await convert(data, png)).bytes)).toBe(true)
    }
  })

  it('leaves large remote JPEG scans unchecked', async () => {
    let total = 0
    const remote = {
      size: 50_000_000,
      async read(offset: number, length: number) {
        total += length
        const bytes = new Uint8Array(length)
        bytes.set(files.jpeg.subarray(offset, offset + length))
        return bytes
      },
    }
    const plan = await explainConvert(remote, png, detail)
    expect(plan.source?.unchecked?.join()).toContain('256 KiB')
    expect(total).toBeLessThan(1_000_000)
  })

  it('lists the poster separately from the animation', async () => {
    const r = await convert('tests/fixtures/apng/valid/default_separate.png', png, detail)
    expect(r.source).toMatchObject({
      kind: 'animation',
      frames: 2,
      pictures: [{ role: 'main' }, { role: 'preview', width: 4, height: 4 }],
    })
    expect(codes(r)).toContain('PICTURES_DROPPED')
  })

  it('checks comments and ICC data in GIF blocks', async () => {
    const gif = await raw(3).resize(2, 2).gif().toBuffer()
    const { icc } = await sharp(await raw(3).withIccProfile('p3').png().toBuffer()).metadata()
    if (!icc) throw Error('Missing ICC profile')
    const blocks: Uint8Array[] = [Buffer.from('!\xff\x0bICCRGBG1012', 'latin1')]
    for (let at = 0; at < icc.length; at += 255) {
      const piece = icc.subarray(at, at + 255)
      blocks.push(Buffer.from([piece.length]), piece)
    }
    const input = Buffer.concat([
      gif.subarray(0, -1),
      ...blocks,
      Buffer.from([0, 33, 254, 1, 65, 0, 59]),
    ])
    const r = await explainConvert(input, png, detail)
    expect(r.source?.metadata).toEqual(['icc', 'comment'])
    expect(r.source?.color?.profile).toBe('sP3C')
  })

  it('marks format choices that depend on pixels', async () => {
    const recipe = { accept: ['jpeg', 'webp'] } as const
    const p = await explainConvert(files.clear, recipe, detail)
    expect(p.changes).toContainEqual(
      expect.objectContaining({ code: 'LOSSY_ENCODING', possible: true, because: 'accept' }),
    )
    const r = await convert(files.clear, recipe, detail)
    expect(r.source).toEqual(p.source)
    expect(r.changes.every((c) => !c.possible && codes(p).includes(c.code))).toBe(true)
  })

  it('checks animated AVIF metadata and rounded frame delays', async () => {
    const file = 'benchmark/corpus/files/avif/colors-animated-8bpc-alpha-exif-xmp.avif'
    const plan = await explainConvert(file, { format: 'webp' }, detail)
    expect(plan.source?.metadata).toEqual(expect.arrayContaining(['exif', 'xmp']))
    expect(plan.source?.pictures[1]?.role).toBe('alpha')
    expect(codes(plan)).toContain('TIMING_ROUNDED')
    expect(codes(await explainConvert(file, png, detail))).not.toContain('TIMING_ROUNDED')
  })

  it('omits the tiles of the color and alpha grids', async () => {
    const file = 'benchmark/corpus/files/avif/libavif-alpha-grid-gainmap-roles.avif'
    const p = await explainConvert(file, png, detail)
    expect(p.source?.pictures).toMatchObject([
      { role: 'main', width: 512, height: 600 },
      { role: 'alpha' },
      { role: 'gain-map', width: 64, height: 80 },
    ])
    expect(codes(p)).toContain('HDR_TO_SDR')
  })

  it('lists layer numbers and omits their names', async () => {
    const file = 'tests/fixtures/psd/layer-name-emoji.psd'
    const r = await explainConvert(file, { ...png, dataset: 2 }, detail)
    expect(r.source?.pictures).toContainEqual({ role: 'layer', dataset: 2, width: 4, height: 4 })
    expect(JSON.stringify(r)).not.toContain('👽')
    const merged = await explainConvert('tests/fixtures/psd/transparentbg-gimp.psd', png, detail)
    expect(codes(merged)).toContain('LAYERS_MERGED')
  })

  it('lists a JPEG XL preview', async () => {
    const p = await explainConvert(
      'tests/fixtures/jpegxl/m6-preview/embedded-preview.jxl',
      png,
      detail,
    )
    expect(p.source?.pictures[1]).toEqual({ role: 'preview', width: 333, height: 77 })
  })

  it('counts TIFF pages separately from frames in time', async () => {
    const bytes = await sharp([files.jpeg, files.jpeg], { join: { animated: true } })
      .tiff()
      .toBuffer()
    const p = await explainConvert(bytes, { ...png, frame: 1 }, detail)
    expect(p.source).toMatchObject({
      kind: 'pages',
      frames: 1,
      pages: 2,
      pictures: [
        { role: 'main', frame: 0 },
        { role: 'other', frame: 1 },
      ],
    })
    expect(p.changes).toContainEqual(
      expect.objectContaining({
        code: 'FRAMES_DROPPED',
        loss: 'pictures',
        from: 2,
        to: { frame: 1 },
      }),
    )
  })

  it('counts the icon sizes that did not fit in the list', async () => {
    const image = await raw(3).resize(1, 1).png().toBuffer()
    const table = Buffer.alloc(6 + 65 * 16)
    table.set([0, 0, 1, 0, 65, 0])
    for (let i = 0; i < 65; i++) {
      const at = 6 + 16 * i
      table.set([1, 1, 0, 0, 1, 0, 24, 0], at)
      table.writeUInt32LE(image.length, at + 8)
      table.writeUInt32LE(table.length + i * image.length, at + 12)
    }
    const p = await explainConvert(
      Buffer.concat([table, ...Array.from({ length: 65 }, () => image)]),
      png,
      detail,
    )
    expect(p.source).toMatchObject({ kind: 'sizes', frames: 1, morePictures: 1 })
    expect(p.source?.pictures).toHaveLength(64)
    expect(p.source?.pictures[0]?.role).toBe('main')
    expect(p.changes).toContainEqual(
      expect.objectContaining({
        code: 'PICTURES_DROPPED',
        from: expect.objectContaining({ count: 64 }),
      }),
    )
  })
})

describe('convert photos', () => {
  it('equals the hand-written pipeline and gives the same bytes from its returned recipe', async () => {
    const cases: [
      keyof typeof files,
      ConvertRecipe,
      (image: Opened) => { toBuffer(): Promise<Uint8Array> },
    ][] = [
      [
        'jpeg',
        { format: 'webp', width: 60 },
        (i) => i.resize({ width: 60, withoutEnlargement: true }).webp({ quality: 80 }),
      ],
      ['turned', { format: 'png' }, (i) => i.png()],
      [
        'turned',
        { format: 'jpeg', width: 30, height: 30, fit: 'cover', quality: 60 },
        (i) => i.resize({ width: 30, height: 30, fit: 'cover' }).jpeg({ quality: 60 }),
      ],
      [
        'clear',
        { format: 'jpeg', background: '#102030' },
        (i) => i.jpeg({ quality: 80, background: '#102030' }),
      ],
      ['clear', { format: 'webp', quality: 50 }, (i) => i.webp({ quality: 50 })],
    ]
    for (const [name, recipe, hand] of cases) {
      const input = files[name]
      const result = await convert(input, recipe)
      const image = (await images.open(input, { colorOutput: 'srgb' })).autoOrient()
      expect(same(result.bytes, await hand(image).toBuffer()), JSON.stringify(recipe)).toBe(true)
      const again = await convert(input, result.recipe)
      expect(same(again.bytes, result.bytes)).toBe(true)
      expect(again.recipe).toEqual(result.recipe)
    }
  })

  it('cuts the region from the upright picture', async () => {
    const region = { x: 10, y: 20, width: 40, height: 50 }
    const { bytes } = await convert(files.turned, { format: 'png', region })
    const cut = await sharp(files.turned)
      .autoOrient()
      .extract({ left: 10, top: 20, width: 40, height: 50 })
      .raw()
      .toBuffer()
    const ours = await sharp(bytes).raw().toBuffer()
    // Both decode the same JPEG, with a rounding of their own.
    expect(Math.max(...ours.map((value, i) => Math.abs(value - (cut[i] ?? 0))))).toBeLessThan(6)
    await expect(
      convert(files.turned, { format: 'png', region: { ...region, x: 60 } }),
    ).rejects.toThrow('outside the picture of 80 x 120 upright pixels')
  })

  it('passes a declared Blob type to the reporter without using it to select a reader', async () => {
    const file = new Blob([Uint8Array.from(files.jpeg)], { type: 'image/png' })
    const describe = vi
      .spyOn(descriptions, 'describeSource')
      .mockImplementation(async () => ({ changes, report }) => ({ changes, report }))
    try {
      const recipe = { format: 'png' } as const
      const options = { describe: true }
      await convertPortable(file, recipe, options)
      await explainConvert({ file }, recipe, options)
      await convertMany({ file }, { small: recipe }, options)
      expect(describe).toHaveBeenCalledTimes(3)
      for (const [input] of describe.mock.calls)
        expect(input).toMatchObject({
          plan: { file: { metadata: { format: 'jpeg' } } },
          job: { declared: { mimeType: 'image/png' } },
        })
    } finally {
      describe.mockRestore()
    }
  })

  it('plans known precision loss on both photo and data routes', async () => {
    const color = await raw(3).toColourspace('rgb16').png().toBuffer()
    const gray = await raw(3).toColourspace('grey16').png().toBuffer()
    for (const [file, format] of [
      [color, 'jpeg'],
      [gray, 'png'],
    ] as const) {
      const plan = await explainConvert(file, { format })
      const made = await convert(file, { format })
      const loss = made.changes.find(({ code }) => code === 'PRECISION_REDUCED')
      expect(loss).toBeDefined()
      expect(plan.changes).toContainEqual(loss)
      expect(plan.report).toContain(loss?.message)
    }
    for (const recipe of [{ format: 'png' }, { accept: ['png'] }] as const)
      expect(codes(await explainConvert(color, recipe))).not.toContain('PRECISION_REDUCED')
  })

  it('says what the output no longer carries', async () => {
    const turned = await convert(files.turned, { format: 'webp' })
    expect(codes(turned)).toEqual(['TURNED', 'METADATA_DROPPED'])
    expect([turned.width, turned.height]).toEqual([80, 120])
    const placed = await convert(files.gps, { format: 'webp' })
    expect(placed.changes[0]?.message).toContain('the GPS position')
    const filled = await convert(files.clear, { format: 'jpeg' })
    expect(codes(filled)).toEqual(['ALPHA_FLATTENED'])
    expect(codes(await convert(files.clear, { format: 'webp' }))).toEqual([])
    const flat = await sharp({ create: { width: 9, height: 9, channels: 3, background: '#123' } })
      .png()
      .toBuffer()
    expect(codes(await convert(flat, { format: 'webp' }))).toEqual(['BLANK_OUTPUT'])
    const wide = await raw(3).toColourspace('rgb16').png().toBuffer()
    expect(codes(await convert(wide, { format: 'jpeg' }))).toEqual(['PRECISION_REDUCED'])
    expect(codes(await convert(wide, { format: 'png' }))).toEqual([])
    const gainMap = 'libavif-seine-sdr-gainmap-srgb-icc.avif'
    const bright = await convert(`benchmark/corpus/files/avif/${gainMap}`, { format: 'jpeg' })
    expect(codes(bright)).toEqual(['PICTURES_DROPPED', 'METADATA_DROPPED'])
    const icon = 'benchmark/corpus/files/ico-mixed-16-32-256.ico'
    const { changes } = await convert(icon, { format: 'png' })
    expect(changes[0]).toEqual({
      code: 'PICTURES_DROPPED',
      message: 'The file holds 2 more versions of the icon. The output has the largest one.',
    })
  })

  it('shows gray with 16 bits next to its opacity without asking', async () => {
    const samples = Uint16Array.of(0, 65535, 32768, 40000, 65535, 0)
    const raster = { width: 3, height: 1, channels: 2, type: 'uint16' } as const
    const file = tiff({ ...raster, sample: (x, _y, c) => samples[2 * x + c] ?? 0 })
    const { bytes, changes } = await convert(file, { format: 'png', range: [0, 65535] })
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
    expect(info.channels).toBe(4)
    expect([...data]).toEqual([0, 0, 0, 255, 128, 128, 128, 156, 255, 255, 255, 0])
    expect(changes.map(({ code }) => code)).toEqual(['VALUES_TO_COLORS', 'PRECISION_REDUCED'])
    const background = '#ffffff'
    const expected = await sharp(bytes).flatten({ background }).raw().toBuffer()
    for (const maxBytes of [undefined, 1000]) {
      const made = await convert(file, {
        format: 'png',
        range: [0, 65535],
        background,
        ...(maxBytes ? { maxBytes } : {}),
      })
      expect(codes(made).filter((code) => code === 'ALPHA_FLATTENED')).toHaveLength(1)
      const actual = await sharp(made.bytes).raw().toBuffer()
      expect(actual.length).toEqual(expected.length)
      expect(
        Math.max(...actual.map((v, i) => Math.abs(v - (expected[i] ?? 0)))),
      ).toBeLessThanOrEqual(1)
    }
    const kept = await convert(file, { format: 'tiff' })
    expect(Uint16Array.from(readTiff(kept.bytes ?? new Uint8Array()).data)).toEqual(samples)
    await expect(
      convert(tiff({ ...raster, channels: 5, sample: () => 9 }), { format: 'png' }),
    ).rejects.toMatchObject({ code: 'CHOOSE_COMPONENT', suggested: { component: 0 } })
  })

  it('never enlarges and keeps the shape within a number of pixels', async () => {
    const large = await convert(files.jpeg, { format: 'png', width: 500, height: 500 })
    expect([large.width, large.height, large.exact]).toEqual([120, 80, true])
    const small = await convert(files.jpeg, { format: 'png', maxPixels: 2400 })
    expect([small.width, small.height, small.exact]).toEqual([60, 40, false])
    const square = await convert(files.jpeg, {
      format: 'png',
      width: 200,
      height: 200,
      fit: 'cover',
    })
    expect([square.width, square.height]).toEqual([80, 80])
  })
})

type Opened = ReturnType<Awaited<ReturnType<typeof images.open>>['autoOrient']>

describe('convert in the portable build', () => {
  it('gives the pixels of the Node.js build', async () => {
    const recipe = { format: 'png', width: 70, maxPixels: 3000 } as const
    const pixels = async ({ bytes }: { bytes: Uint8Array }) => sharp(bytes).raw().toBuffer()
    const portable = await convertPortable(files.turned, recipe)
    const node = await convert(files.turned, recipe)
    expect(same(await pixels(portable), await pixels(node))).toBe(true)
    expect(portable.recipe).toEqual(node.recipe)
  })
})

describe('convert size limits', () => {
  it('lowers the quality before the size and never passes the limit', async () => {
    const free = await convert(files.jpeg, { format: 'jpeg', quality: 90 })
    const lowest = await convert(files.jpeg, { format: 'jpeg', quality: 50 })
    for (const share of [0.9, 0.5, 0.3, 0.2]) {
      const maxBytes = Math.floor(free.size * share)
      const result = await convert(files.jpeg, { format: 'jpeg', quality: 90, maxBytes })
      expect(result.bytes.length).toBeLessThanOrEqual(maxBytes)
      expect(result.size).toBe(result.bytes.length)
      expect(codes(result)).toContain('QUALITY_CHOSEN')
      // The picture only gets smaller when quality 50 does not fit at the full size.
      if (result.width < width) expect(lowest.size).toBeGreaterThan(maxBytes)
      expect(same((await convert(files.jpeg, result.recipe)).bytes, result.bytes)).toBe(true)
    }
    const text = await convert(files.jpeg, { format: 'webp', maxBase64Bytes: 1000 })
    expect(Buffer.from(text.bytes).toString('base64').length).toBeLessThanOrEqual(1000)
  })

  it('reduces the long side even when the width rounds back to one pixel', async () => {
    const input = await images.create({ width: 1, height: 6000 }).png().toUint8Array()
    await expect(
      convertPortable(
        input,
        { format: 'jpeg', maxBytes: 10 },
        { signal: AbortSignal.timeout(2000) },
      ),
    ).rejects.toThrow('No file fits with "maxBytes" set to 10')
  })

  it('says how close it came when no file fits', async () => {
    const error = await failure(convert(files.jpeg, { format: 'jpeg', maxBytes: 100 }))
    expect(error).toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(error?.message).toMatch(
      /^No file fits with "maxBytes" set to 100\. The smallest was [\d,]+ bytes \(JPEG at quality \d+, 32 x 21 pixels\)\. Raise the limit\.$/u,
    )
    const fixed = { format: 'png', width: 40, height: 40, fit: 'cover', maxBytes: 100 } as const
    await expect(convert(files.jpeg, fixed)).rejects.toThrow('set a smaller width and height')
  })

  it('reports the tightest limit in the units of the caller and gives ties to maxBytes', async () => {
    const recipe = { format: 'jpeg', width: 40, height: 40, fit: 'fill' } as const
    const { bytes } = await convert(files.jpeg, { ...recipe, quality: 1 })
    const encoded = Buffer.from(bytes).toString('base64').length
    for (const [limits, limit, smallest] of [
      [{ maxBytes: 100 }, 'maxBytes', bytes.length],
      [{ maxBase64Bytes: 128 }, 'maxBase64Bytes', encoded],
      [{ maxBytes: 100, maxBase64Bytes: 131 }, 'maxBase64Bytes', encoded],
      [{ maxBytes: 96, maxBase64Bytes: 131 }, 'maxBytes', bytes.length],
      [{ maxBytes: 95, maxBase64Bytes: 131 }, 'maxBytes', bytes.length],
    ] as const) {
      const request: ConvertRecipe = { ...recipe, ...limits }
      const error = await failure(convert(files.jpeg, request))
      if (!(error instanceof ImageError)) throw error
      expect(error.code).toBe('LIMIT_EXCEEDED')
      expect(error.details).toEqual({
        stage: 'encode',
        limit,
        unit: 'bytes',
        allowed: request[limit],
        smallest,
        bytesWritten: 0,
      })
      expect(error.message).toContain(`"${limit}" set to ${request[limit]}`)
      if (limit === 'maxBase64Bytes') expect(error.message).toContain('96 file bytes')
    }
  })

  it('reports the same failure for managed trials and writes nothing to a sink', async () => {
    const recipe = {
      format: 'jpeg',
      width: 40,
      height: 40,
      fit: 'fill',
      maxBase64Bytes: 128,
    } as const
    const sink = { write: vi.fn(), close: vi.fn(), abort: vi.fn() }
    const error = await failure(convert(files.jpeg, recipe))
    if (!(error instanceof ImageError)) throw error
    const maxManagedBytes = 8 << 20
    const expected = { code: 'LIMIT_EXCEEDED', details: error.details }
    await expect(convert(files.jpeg, recipe, { maxManagedBytes })).rejects.toMatchObject(expected)
    await expect(convert(files.jpeg, recipe, { sink })).rejects.toMatchObject(expected)
    await expect(convert(files.jpeg, recipe, { sink, maxManagedBytes })).rejects.toMatchObject(
      expected,
    )
    expect(sink.write).not.toHaveBeenCalled()
    expect(sink.close).not.toHaveBeenCalled()
    expect(sink.abort).toHaveBeenCalledTimes(2)
  })
})

describe('convert to what a receiver accepts', () => {
  const accept = ['png', 'jpeg', 'webp'] as const

  it('picks the format from the pixels', async () => {
    const format = async (input: Uint8Array, list: ConvertRecipe['accept'] = accept) =>
      (await convert(input, { accept: list, width: 100 })).recipe.format
    expect(await format(files.screen)).toBe('png')
    expect(await format(files.jpeg)).toBe('jpeg')
    expect(await format(files.clear)).toBe('webp')
    expect(await format(files.clear, ['jpeg'])).toBe('jpeg')
  })

  it('replays the border color of a contained photo', async () => {
    const made = await convert(files.clear, {
      format: 'png',
      width: 31,
      height: 42,
      fit: 'contain',
      background: '#ff8800',
    })
    if (!made.program) throw Error('Missing program')
    const { picture } = await replay(files.clear, made.program).results()
    if (!picture?.bytes) throw Error('Missing picture')
    const pixels = (bytes: Uint8Array) => sharp(bytes).ensureAlpha().raw().toBuffer()
    expect((await pixels(picture.bytes)).equals(await pixels(made.bytes))).toBe(true)
  })

  it('replays fitting files only with an exact encoder and without the original byte cap', async () => {
    for (const input of [files.clear, await raw(3).webp({ lossless: true }).toBuffer()]) {
      const made = await convert(input, { accept, maxBytes: input.length })
      expect(made.unchanged).toBe(true)
      const { program } = made
      if (!program) throw Error('Missing lossless program')
      expect(program.outputs?.picture).toEqual(
        made.mimeType === 'image/png' ? { format: 'png' } : { format: 'webp', lossless: true },
      )
      const { picture } = await replay(input, program).results()
      if (!picture?.bytes) throw Error('Missing picture')
      const pixels = (data: Uint8Array) => sharp(data).ensureAlpha().raw().toBuffer()
      expect(await pixels(picture.bytes)).toEqual(await pixels(input))
    }
  })

  it('offers just the recipe for unchanged lossy pictures', async () => {
    for (const input of [files.jpeg, await raw(3).webp().toBuffer()]) {
      for (const made of [
        await convert(input, { accept }),
        await explainConvert(input, { accept }),
      ]) {
        expect(made.unchanged).toBe(true)
        expect(made).not.toHaveProperty('program')
        expect(made.report).toContain('Use "recipe"')
        expect(same((await convert(input, made.recipe)).bytes, input)).toBe(true)
      }
    }
  })

  it('returns a file that already fits, but never one with a GPS position', async () => {
    const input = files.jpeg.slice()
    const fits = await convert(input, { accept, maxBytes: 100_000 })
    expect(fits).toMatchObject({
      unchanged: true,
      exact: true,
      changes: [],
      mimeType: 'image/jpeg',
    })
    expect(same(fits.bytes, files.jpeg)).toBe(true)
    // The result does not share memory with the input.
    expect(fits.bytes.buffer).not.toBe(input.buffer)
    for (const input of [files.gps, files.turned])
      expect((await convert(input, { accept })).unchanged).toBe(false)
    // A phone can append a second photo, with a position of its own.
    const two = Buffer.concat([files.jpeg, files.gps])
    expect((await convert(two, { accept })).unchanged).toBe(false)
    const clean = await convert(files.gps, { accept })
    expect((await sharp(clean.bytes).metadata()).exif).toBeUndefined()
  })
})

describe('a background in every picture format', () => {
  const background = '#ffffff'
  const alpha = 'ALPHA_FLATTENED'
  const pixels = (input: Uint8Array) => sharp(input).raw().toBuffer()
  const edge = async () => {
    const data = new Uint8Array(48 * 16 * 4)
    for (let i = 0; i < 48 * 16; i++) data[i * 4 + 3] = i % 48 < 16 ? 0 : i % 48 < 32 ? 128 : 255
    return sharp(data, { raw: { width: 48, height: 16, channels: 4 } })
      .png()
      .toBuffer()
  }
  it.each(['jpeg', 'png', 'webp', 'gif', 'avif'] as const)(
    'fills a partly transparent edge in %s',
    async (format) => {
      const input = await edge()
      const expected = await sharp(input).flatten({ background }).raw().toBuffer()
      const result = await convert(input, {
        format,
        background,
        ...(format === 'webp' || format === 'avif' ? { lossless: true } : {}),
      })
      expect(codes(result)).toEqual([alpha])
      expect(result.report).toContain(background)
      expect(result.recipe.background).toBe(background)
      expect((await sharp(result.bytes).metadata()).hasAlpha).toBe(false)
      const actual = await pixels(result.bytes)
      expect(actual.length).toBe(expected.length)
      expect(
        Math.max(...actual.map((v, i) => Math.abs(v - (expected[i] ?? 0)))),
      ).toBeLessThanOrEqual(format === 'jpeg' ? 2 : 0)
      expect(same((await convert(input, result.recipe)).bytes, result.bytes)).toBe(true)
      if (!result.program) throw Error('Missing program')
      const { picture } = await replay(input, result.program).results()
      if (!picture?.bytes) throw Error('Missing picture')
      expect(await pixels(picture.bytes)).toEqual(actual)
    },
  )

  it('blends all 16 bits of each PNG sample', async () => {
    const data = Uint16Array.of(
      123,
      1025,
      53456,
      32768,
      10,
      30,
      40,
      65535,
      64513,
      129,
      65535,
      65534,
    )
    const input = await sharp(data, { raw: { width: 3, height: 1, channels: 4 } })
      .toColourspace('rgb16')
      .png()
      .toBuffer()
    const raw16 = async (image: ReturnType<typeof sharp>) => {
      const bytes = await image.toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer()
      return new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2)
    }
    const { bytes, changes, program } = await convert(input, {
      format: 'png',
      background: '#000000',
    })
    if (!program) throw Error('Missing program')
    const { picture } = await replay(input, program).results()
    if (!picture?.bytes) throw Error('Missing picture')
    expect(await raw16(sharp(picture.bytes))).toEqual(await raw16(sharp(bytes)))
    expect(changes.map((item) => item.code)).toEqual([alpha])
    expect(await sharp(bytes).metadata()).toMatchObject({ depth: 'ushort', hasAlpha: false })
    const expected = await raw16(sharp(input).flatten({ background: '#000000' }))
    const actual = await raw16(sharp(bytes))
    // Sharp truncates. Like JPEG we round to the nearest integer.
    expect(Math.max(...actual.map((v, i) => Math.abs(v - (expected[i] ?? 0))))).toBeLessThanOrEqual(
      1,
    )
    expect([...actual]).toEqual([62, 513, 26728, 10, 30, 40, 64512, 129, 65534])
    const limited = await convert(input, {
      accept: ['png'],
      background: '#000000',
      maxBytes: 1024,
    })
    if (!limited.program) throw Error('Missing program')
    const again = await replay(input, limited.program).results()
    if (!again.picture?.bytes) throw Error('Missing picture')
    expect(await raw16(sharp(again.picture.bytes))).toEqual(actual)
  })

  it('checks opacity before passing through a fitting file and ignores pixels outside the region', async () => {
    const input = await edge()
    const accept = ['png'] as const
    const made = await convert(input, { accept, background, maxBytes: 1000 })
    expect(made.unchanged).toBe(false)
    expect(codes(made)).toEqual([alpha])
    expect(await pixels(made.bytes)).toEqual(
      await sharp(input).flatten({ background }).raw().toBuffer(),
    )
    const region = { x: 32, y: 0, width: 16, height: 16 }
    const solid = await sharp(input)
      .extract({ left: 32, top: 0, width: 16, height: 16 })
      .png()
      .toBuffer()
    expect((await sharp(solid).metadata()).hasAlpha).toBe(true)
    const cropped = await convert(input, { format: 'png', region, background })
    expect(codes(cropped)).not.toContain(alpha)
    for (const file of [files.screen, solid]) {
      const result = await convert(file, { accept, background, maxBytes: file.length })
      expect(result.unchanged).toBe(true)
      expect(result.changes).toEqual([])
      expect(same(result.bytes, file)).toBe(true)
    }
  })

  it('checks a WebP even when the lossless header hints that it is opaque', async () => {
    const input = await sharp(await edge())
      .webp({ lossless: true })
      .toBuffer()
    expect(input.toString('ascii', 12, 16)).toBe('VP8L')
    input[24] = (input[24] ?? 0) & 0xef
    const made = await convert(input, { accept: ['webp'], lossless: true, background })
    expect(made.unchanged).toBe(false)
    expect(codes(made)).toEqual([alpha])
    expect(await pixels(made.bytes)).toEqual(
      await sharp(await edge())
        .flatten({ background })
        .raw()
        .toBuffer(),
    )
    const jpeg = await convert(input, { format: 'jpeg', background: '#000000' })
    expect((await pixels(jpeg.bytes)).every((value) => value < 3)).toBe(true)
  })

  it('saves the metadata policy that GIF used when chosen through accept', async () => {
    const recipe = { accept: ['gif'], metadata: 'basic', color: 'keep', width: 8 } as const
    const options = { describe: true, verify: true }
    const made = await convert(files.gps, recipe, options)
    expect(made.recipe).toMatchObject({ format: 'gif', metadata: 'none', color: 'srgb' })
    expect(codes(made)).toContain('METADATA_DROPPED')
    expect(same((await convert(files.gps, made.recipe, options)).bytes, made.bytes)).toBe(true)
    expect(recipe.metadata).toBe('basic')
  })

  it('fills uncovered parts of a GIF canvas even without a transparent palette entry', async () => {
    const input = await sharp({ create: { width: 8, height: 4, channels: 3, background: 'black' } })
      .gif()
      .toBuffer()
    input.writeUInt16LE(10, 6)
    const made = await convert(input, { accept: ['gif'], background })
    expect(codes(made).filter((code) => code === alpha)).toHaveLength(1)
    expect([...(await pixels(made.bytes)).subarray(21, 30)]).toEqual([
      0, 0, 0, 255, 255, 255, 255, 255, 255,
    ])
  })

  it('uses the filled rows again when a WebP needs a lower quality', async () => {
    const { size } = await convert(files.clear, { format: 'webp', background })
    const recipe = { format: 'webp', background, maxBytes: size - 1 } as const
    const made = await convert(files.clear, recipe)
    expect(made.size).toBeLessThanOrEqual(recipe.maxBytes)
    expect(codes(made)).toEqual([alpha, 'QUALITY_CHOSEN'])
    expect((await sharp(made.bytes).metadata()).hasAlpha).toBe(false)
    expect(same((await convert(files.clear, made.recipe)).bytes, made.bytes)).toBe(true)
  })

  const canvas = { width: 32, height: 32, fit: 'contain', background: 'transparent' } as const

  it('keeps the clear border separate from a white fill in a group and in its plan', async () => {
    const input = await edge()
    const recipes = {
      clear: { ...canvas, format: 'png' },
      white: { ...canvas, format: 'png', background },
    } as const
    const options = { describe: true, verify: true }
    const plan = await explainConvertMany(input, recipes, options)
    const { clear, white } = await convertMany(input, recipes, options)
    expect(plan.outputs.clear).toEqual(await explainConvert(input, recipes.clear, options))
    expect(plan.outputs.clear?.changes.map((change) => change.code)).not.toContain(alpha)
    expect(codes(clear)).not.toContain(alpha)
    expect(codes(white)).toContain(alpha)
    expect(clear.checks).toContainEqual(expect.objectContaining({ name: 'alpha', actual: true }))
    const data = await pixels(clear.bytes)
    expect(data[3]).toBe(0)
    expect(data[(32 * 16 + 16) * 4 + 3]).toBe(128)
    expect(data[(32 * 16 + 31) * 4 + 3]).toBe(255)
    expect(clear.program).toBeUndefined()
    expect(clear.recipe.background).toBe('transparent')
    expect(same(clear.bytes, (await convert(input, clear.recipe)).bytes)).toBe(true)
    expect(same(white.bytes, (await convert(input, recipes.white)).bytes)).toBe(true)
  })

  it.each(['webp', 'avif', 'tiff', 'gif'] as const)(
    'keeps a red edge next to clear padding in %s',
    async (format) => {
      const input = await sharp({
        create: { width: 32, height: 18, channels: 3, background: 'red' },
      })
        .png()
        .toBuffer()
      const result = await convert(input, { ...canvas, format }, { verify: true })
      const data = await sharp(result.bytes).ensureAlpha().raw().toBuffer()
      for (const y of [6, 7, 24, 25])
        for (let x = 0; x < 32; x++) {
          const start = (32 * y + x) * 4
          const visible = y === 7 || y === 24
          expect(data[start + 3]).toBe(visible ? 255 : 0)
          if (visible) expect(data[start]).toBeGreaterThan(240)
        }
    },
  )

  it('keeps the color of a single pixel on an odd canvas', async () => {
    const input = await sharp({
      create: { width: 1, height: 1, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer()
    for (const format of ['avif', 'webp'] as const) {
      const result = await convert(input, { ...canvas, format, width: 33, height: 33 })
      const data = await sharp(result.bytes).ensureAlpha().raw().toBuffer()
      expect(data[4 * (16 * 33 + 16)]).toBeGreaterThan(245)
    }
  })

  it('asks for a solid background before coloring measured values with a palette', async () => {
    const input = await raw(3).toColourspace('grey16').png().toBuffer()
    const recipe = { ...canvas, format: 'png', palette: 'viridis' } as const
    await expect(convert(input, recipe)).rejects.toThrow('solid background')
    await expect(explainConvert(input, recipe)).rejects.toThrow('solid background')
  })

  it('skips JPEG even when the original JPEG fits, and keeps an accepted PNG', async () => {
    const input = await edge()
    const recipe = { accept: ['jpeg', 'png'], background: 'transparent' } as const
    const original = await convert(input, recipe)
    expect(original.unchanged).toBe(true)
    expect((await explainConvert(input, recipe)).unchanged).toBe(true)
    const photo = await sharp(input).jpeg().toBuffer()
    expect((await convert(photo, recipe)).mimeType).toBe('image/png')
    expect(
      same(
        (await convert(input, { format: 'png', background: 'transparent' })).bytes,
        (await convert(input, { format: 'png' })).bytes,
      ),
    ).toBe(true)
    for (const output of [{ format: 'jpeg' }, { accept: ['jpeg'] }] as const)
      await expect(
        convert(new Uint8Array(), { ...output, background: 'transparent' }),
      ).rejects.toThrow(/JPEG.*PNG/u)
    expect(() => checkRecipe({ format: 'png', background: '#00000000' })).toThrow('transparent')
  })

  it('uses the raw SVG reader to write a padded TIFF', async () => {
    const logo = rasterizeSvg(
      '<svg width="4" height="2"><rect width="4" height="2" fill="red"/></svg>',
    )
    const result = await convert(logo, { ...canvas, format: 'tiff' }, { verify: true })
    expect((await pixels(result.bytes))[3]).toBe(0)
  })

  it('keeps a transparent copy next to a filled copy and replays contain with no fill', async () => {
    const input = await edge()
    const options = { format: 'png', width: 24, height: 24, fit: 'contain' } as const
    const { clear, solid } = await convertMany(input, {
      clear: options,
      solid: { ...options, background: '#ff8800' },
    })
    expect((await sharp(clear.bytes).metadata()).hasAlpha).toBe(true)
    expect(same((await convert(input, clear.recipe)).bytes, clear.bytes)).toBe(true)
    expect(codes(solid)).toEqual([alpha])
    const actual = await pixels(solid.bytes)
    expect([...actual.subarray(0, 3)]).toEqual([255, 136, 0])
    expect([...actual.subarray(24 * 12 * 3, 24 * 12 * 3 + 3)]).toEqual([255, 136, 0])
  })

  it('reports soft edges in a later GIF frame only when the output loses them', async () => {
    const first = await sharp({ create: { width: 8, height: 4, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
    for (const opacity of [0, 0.5]) {
      const last = await sharp({
        create: {
          width: 8,
          height: 4,
          channels: 4,
          background: { r: 0, g: 0, b: 255, alpha: opacity },
        },
      })
        .png()
        .toBuffer()
      const input = await sharp([first, last], { join: { animated: true } })
        .webp({ lossless: true })
        .toBuffer()
      const made = await convert(input, { accept: ['gif'], maxBytes: 2000 }, { verify: true })
      expect(codes(made).filter((code) => code === alpha)).toHaveLength(opacity ? 1 : 0)
      expect((await sharp(made.bytes, { animated: true }).metadata()).pages).toBe(2)
    }
  })

  it('fills each displayed frame and reports the change once', async () => {
    const frame = await edge()
    const input = await sharp([frame, await sharp(frame).flop().png().toBuffer()], {
      join: { animated: true },
    })
      .webp({ lossless: true, delay: [100, 200] })
      .toBuffer()
    for (const format of ['png', 'gif', 'webp', 'avif'] as const) {
      const made = await convert(input, {
        format,
        background,
        maxBytes: 2000,
        ...(format === 'webp' || format === 'avif' ? { lossless: true } : {}),
      })
      expect(codes(made)).toEqual([alpha])
      expect(same((await convert(input, made.recipe)).bytes, made.bytes)).toBe(true)
      if (format === 'webp' || format === 'gif') {
        const metadata = await sharp(made.bytes, { animated: true }).metadata()
        expect(metadata.hasAlpha).toBe(false)
      }
      for (const index of [0, 1]) {
        const png = await convert(made.bytes, { format: 'png', frame: index })
        const expected = await sharp(input, { page: index })
          .flatten({ background })
          .raw()
          .toBuffer()
        expect(await sharp(png.bytes).removeAlpha().raw().toBuffer()).toEqual(expected)
        expect(
          (await sharp(png.bytes).ensureAlpha().raw().toBuffer()).every(
            (v, i) => i % 4 !== 3 || v === 255,
          ),
        ).toBe(true)
      }
    }
  })
})

describe('convert animations', () => {
  it('keeps every frame when the format can, and reports the loss when it cannot', async () => {
    const frame = (background: string) =>
      sharp({ create: { width: 20, height: 10, channels: 3, background } })
        .png()
        .toBuffer()
    const animation = await sharp([await frame('red'), await frame('blue'), await frame('lime')], {
      join: { animated: true },
    })
      .gif()
      .toBuffer()
    const kept = await convert(animation, { format: 'webp' })
    expect((await sharp(kept.bytes, { animated: true }).metadata()).pages).toBe(3)
    expect(codes(kept)).not.toContain('FRAMES_DROPPED')
    // A program works on one picture, so the report sends the reader to the recipe.
    expect(kept).not.toHaveProperty('program')
    expect(await explainConvert(animation, { format: 'webp' })).not.toHaveProperty('program')
    expect(kept.report).toContain('Use "recipe"')
    expect(same((await convert(animation, kept.recipe)).bytes, kept.bytes)).toBe(true)
    const still = await convert(animation, { format: 'jpeg' })
    expect(codes(still)).toContain('FRAMES_DROPPED')
    expect(still.report).not.toContain('"program"')
    expect(still.recipe.frame).toBe(0)
    const numbers = await convert(animation, { format: 'tiff', frame: 1 })
    expect(numbers.report).toContain('The file has 3 frames. The output holds frame 1.')
    const last = await convert(animation, { format: 'png', frame: 2 })
    expect([...(await sharp(last.bytes).raw().toBuffer()).subarray(0, 3)]).toEqual([0, 255, 0])
    await expect(convert(animation, { format: 'png', frame: 3 })).rejects.toThrow(
      'a number from 0 to 2',
    )
  })
})

describe('convert outputs', () => {
  it('makes several files that equal the single ones', async () => {
    const recipes = {
      small: { format: 'webp', width: 40 },
      square: { format: 'jpeg', width: 30, height: 30, fit: 'cover' },
      tight: { format: 'jpeg', maxBytes: 1500 },
      part: { format: 'png', region: { x: 1, y: 2, width: 9, height: 8 } },
    } as const satisfies Record<string, ConvertRecipe>
    const many = await convertMany(files.turned, recipes)
    expect(Object.keys(many)).toEqual(Object.keys(recipes))
    for (const name of ['small', 'square', 'tight', 'part'] as const)
      expect(many[name]).toEqual(await convert(files.turned, recipes[name]))
    await expect(convertMany(files.jpeg, { bad: { format: 'png', quality: 3 } })).rejects.toThrow(
      'bad: "png" has no "quality"',
    )
  })

  it('chooses the camera preview separately for each output', async () => {
    const file = 'tests/fixtures/dng/preview.dng'
    const small = { accept: ['jpeg', 'png'], width: 4 } as const
    const padded = { format: 'png', width: 18, height: 14, fit: 'contain' } as const
    const fixed = { format: 'png', width: 4 } as const
    const options = { describe: true, verify: true }
    const expected = {
      fixed: await convert(file, fixed, options),
      small: await convert(file, small, options),
      padded: await convert(file, padded, options),
    }
    expect(expected.small.report).toContain('embedded JPEG')
    expect(expected.padded.report).toContain('Developed DNG')
    for (const recipes of [
      { fixed, small, padded },
      { padded, small, fixed },
    ])
      expect(await convertMany(file, recipes, options)).toEqual(expected)
  })

  it('keeps 16-bit JPEG XL colors when replaying a padded PNG', async () => {
    const input = 'benchmark/fixtures/jpegxl/conformance-alpha-nonpremultiplied.jxl'
    const recipe = {
      format: 'png',
      width: 18,
      height: 14,
      fit: 'contain',
      background: '#008844',
    } as const
    const result = await convert(input, recipe)
    if (!result.program) throw Error('Missing program')
    const { picture } = await replay(input, result.program).results()
    expect(result.bytes[24]).toBe(16)
    expect(picture?.bytes?.[24]).toBe(16)
    const pixels = (bytes: Uint8Array) =>
      sharp(bytes).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer()
    if (!picture?.bytes) throw Error('Missing picture')
    expect(await pixels(picture.bytes)).toEqual(await pixels(result.bytes))
  })

  it('keeps more than 8 bits in a PNG next to outputs that cannot hold them', async () => {
    const deep = 'benchmark/corpus/files/avif/coded-lossless-12bpc-yuv420-32x24.avif'
    const recipes = {
      original: { format: 'png' },
      half: { format: 'png', width: 16 },
      thumbnail: { format: 'jpeg', width: 10 },
      small: { format: 'webp', width: 20 },
    } as const satisfies Record<string, ConvertRecipe>
    const many = await convertMany(deep, recipes)
    for (const name of ['original', 'half', 'thumbnail', 'small'] as const) {
      expect(many[name]).toEqual(await convert(deep, recipes[name]))
      // The saved recipe gives the same file again.
      expect((await convert(deep, many[name].recipe)).bytes).toEqual(many[name].bytes)
    }
    for (const { bytes, changes } of [many.original, many.half]) {
      // Byte 24 of a PNG is its bit depth.
      expect(bytes[24]).toBe(16)
      expect(changes.map(({ code }) => code)).not.toContain('PRECISION_REDUCED')
    }
  })

  it('keeps the color of transparent pixels in an output of the same size', async () => {
    const file = 'benchmark/corpus/files/webp-lossless-tux-386x395.webp'
    const pixels = async (bytes: Uint8Array) =>
      (await (await images.open(bytes)).toRaw({ format: 'rgba8' })).data
    const alone = await convert(file, { format: 'png' })
    const { full } = await convertMany(file, {
      full: { format: 'png' },
      small: { format: 'jpeg', width: 40 },
    })
    expect(await pixels(full.bytes)).toEqual(await pixels(alone.bytes))
    expect(full.exact).toBe(true)
  })

  it('writes to a sink, and aborts it once when it fails', async () => {
    const calls: string[] = []
    const chunks: Uint8Array[] = []
    const sink: ImageSink = {
      async write(chunk) {
        chunks.push(Uint8Array.from(chunk))
      },
      async close() {
        calls.push('close')
      },
      async abort() {
        calls.push('abort')
      },
    }
    const recipe = { format: 'webp', width: 50 } as const
    const facts = await convert(files.jpeg, recipe, { sink })
    expect(facts).not.toHaveProperty('bytes')
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual((await convert(files.jpeg, recipe)).bytes)
    expect(calls.splice(0)).toEqual(['close'])
    const broken = files.jpeg.slice(0, 700)
    for (const work of [
      () => convert(broken, recipe, { sink }),
      () => convert(files.jpeg, { format: 'jpeg', maxBytes: 50 }, { sink }),
      () => convert(files.jpeg, { format: 'png', quality: 3 }, { sink }),
    ]) {
      await expect(work()).rejects.toThrow()
      expect(calls.splice(0)).toEqual(['abort'])
    }
  })

  it('explains how to open a crop when the JPEG end marker is missing', async () => {
    const cut = files.jpeg.subarray(0, -2)
    const recipe = { format: 'png', region: { x: 8, y: 8, width: 12, height: 12 } } as const
    await expect(convert(cut, recipe)).rejects.toThrow(/end marker.*"tolerantDecoding".*"partial"/u)
    expect((await convert(cut, { ...recipe, tolerantDecoding: 'partial' })).width).toBe(12)
  })

  it('keeps strict and partial decodes separate in either recipe order', async () => {
    const cut = files.jpeg.subarray(0, Math.floor(files.jpeg.length * 0.8))
    const strict = { format: 'jpeg', width: 60 } as const
    const partial = { format: 'png', tolerantDecoding: 'partial' } as const
    expect((await convert(cut, partial)).changes).toContainEqual(
      expect.objectContaining({ code: 'SOURCE_SHORTENED' }),
    )
    for (const recipes of [
      { partial, strict },
      { strict, partial },
    ])
      await expect(convertMany(cut, recipes)).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
  })

  it('reports partial writes on a damaged photo and leaves source errors alone', async () => {
    const recipe = { format: 'jpeg', width: 60 } as const
    const maxManagedBytes = 16 << 20
    let written = 0
    const sink: ImageSink = {
      async write(chunk) {
        written += chunk.length
      },
      async close() {},
      async abort() {},
    }
    const cut = files.jpeg.subarray(0, Math.floor(files.jpeg.length * 0.8))
    const ordinary = await failure(convert(cut, recipe))
    const limited = await failure(convert(cut, recipe, { sink, maxManagedBytes }))
    expect(limited).toMatchObject({
      code: 'TRUNCATED_INPUT',
      message: ordinary?.message,
      details: { bytesWritten: written },
    })
    expect(written).toBeGreaterThan(0)
    const error = Object.freeze(new ImageError('INVALID_INPUT', 'read failed'))
    const source = {
      size: 100,
      async read() {
        throw error
      },
    }
    await expect(convert(source, recipe, { sink, maxManagedBytes })).rejects.toBe(error)
    expect(error.details).toBeUndefined()
    const cause = new Error('read failed')
    const failed = {
      size: 100,
      async read() {
        throw cause
      },
    }
    const wrapped = await failure(convert(failed, recipe, { sink, maxManagedBytes }))
    expect(wrapped).toMatchObject({ code: 'INVALID_INPUT', details: { bytesWritten: 0 } })
    expect(wrapped?.cause).toBe(cause)
  })

  it('names only missing host classes and keeps the caller error as the cause', async () => {
    const run = (error: ReferenceError) =>
      convert(
        files.jpeg,
        { format: 'jpeg' },
        {
          sink: {
            async write() {
              throw error
            },
            async close() {},
            async abort() {},
          },
        },
      )
    const other = new ReferenceError('TextTranscoder is not defined')
    await expect(run(other)).rejects.toBe(other)
    const missing = new ReferenceError('TextDecoder is not defined')
    vi.stubGlobal('TextDecoder', undefined)
    try {
      const error = await failure(run(missing))
      expect(error).toMatchObject({ details: { missing: 'TextDecoder' } })
      expect(error?.cause).toBe(missing)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the original cause when a JPEG read fails after output starts', async () => {
    // The scan extends past the first 256 KiB read.
    const raw = { width: 384, height: 288, channels: 3 } as const
    const pixels = Uint8Array.from(
      { length: raw.width * raw.height * 3 },
      (_, i) => (i * 17) ^ (i >>> 5),
    )
    const jpeg = await sharp(pixels, { raw })
      .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
      .toBuffer()
    const cause = new Error('read failed')
    const source = {
      size: jpeg.length,
      async read(offset: number, length: number) {
        if (offset > 0) throw cause
        return jpeg.subarray(offset, offset + length)
      },
    }
    let written = 0
    const sink: ImageSink = {
      async write(chunk) {
        written += chunk.length
      },
      async close() {},
      async abort() {},
    }
    const error = await failure(
      convert(source, { format: 'jpeg', width: 24 }, { sink, maxManagedBytes: 16 << 20 }),
    )
    expect(written).toBeGreaterThan(0)
    expect(error).toMatchObject({ code: 'INVALID_INPUT', details: { bytesWritten: written } })
    expect(error?.cause).toBe(cause)
  })

  it('keeps a successful close when cancellation follows it', async () => {
    const controller = new AbortController()
    let written = 0
    const sink: ImageSink = {
      async write(chunk) {
        written += chunk.length
      },
      async close() {
        queueMicrotask(() => controller.abort())
      },
      async abort() {},
    }
    const options = { sink, signal: controller.signal, maxManagedBytes: 16 << 20 }
    const result = await convert(files.jpeg, { format: 'jpeg', width: 60 }, options)
    expect(controller.signal.aborted).toBe(true)
    expect(written).toBeGreaterThan(0)
    expect(result.size).toBe(written)
  })

  it('keeps the write failure when cancellation arrives during sink cleanup', async () => {
    const first = new Error('write failed')
    for (const limits of [{}, { maxManagedBytes: 16 << 20 }]) {
      const controller = new AbortController()
      const sink: ImageSink = {
        async write() {
          throw first
        },
        async close() {},
        async abort() {
          controller.abort()
        },
      }
      const options = { ...limits, sink, signal: controller.signal }
      await expect(convert(files.jpeg, { format: 'jpeg', width: 60 }, options)).rejects.toBe(first)
      expect(controller.signal.aborted).toBe(true)
    }
  })

  it('cancels blocked web and Node writes with the conversion signal', async () => {
    for (const format of ['jpeg', 'png'] as const) {
      const input = format === 'jpeg' ? files.jpeg : files.clear
      for (const limits of [{}, { maxManagedBytes: 16 << 20 }]) {
        for (const web of [true, false]) {
          const controller = new AbortController()
          const reason = new Error('stop')
          const stop = () => queueMicrotask(() => controller.abort(reason))
          const sink = web
            ? webSink(
                new WritableStream({
                  write() {
                    stop()
                    return new Promise<void>(() => {})
                  },
                }),
              )
            : nodeSink(new Writable({ write: stop }))
          const work = (web ? convertPortable : convert)(
            input,
            { format, width: 60 },
            { ...limits, sink, signal: controller.signal },
          )
          await expect(work).rejects.toBe(reason)
        }
      }
    }
  })

  it('keeps a write error when abort throws or rejects and calls abort once', async () => {
    const error = Object.freeze(new ImageError('INVALID_INPUT', 'disk full'))
    for (const limits of [{}, { maxManagedBytes: 16 << 20 }]) {
      for (const sync of [true, false]) {
        let aborts = 0
        const sink: ImageSink = {
          async write() {
            throw error
          },
          async close() {},
          abort() {
            aborts++
            if (sync) throw new Error('cleanup failed')
            return Promise.reject(new Error('cleanup failed'))
          },
        }
        await expect(
          convert(files.jpeg, { format: 'jpeg', width: 60 }, { ...limits, sink }),
        ).rejects.toBe(error)
        expect(aborts).toBe(1)
        expect(error.details).toBeUndefined()
      }
    }
  })

  it('explains the work without decoding', async () => {
    const recipe = { format: 'jpeg', width: 30 } as const
    const plan = await explainConvert(files.turned, recipe)
    const {
      width,
      height,
      recipe: finished,
      program,
      changes,
    } = await convert(files.turned, recipe)
    expect(plan).toMatchObject({ width, height, recipe: finished, program, changes })
    expect(plan.reads.region).toEqual({ x: 0, y: 0, width: 120, height: 80 })
    expect(program).toEqual({
      version: 1,
      steps: [{ resize: { width: 30, fit: 'inside' } }],
      outputs: { picture: { format: 'jpeg', quality: 80 } },
    })
  })
})

describe('convert choices', () => {
  it('lists the images and suggests a recipe that needs no further choice', async () => {
    const error = await failure(convert(lif, { format: 'png', width: 64 }))
    if (!(error instanceof ChoiceError)) throw new Error('Expected a choice')
    const { code, choices, suggested } = JSON.parse(JSON.stringify(error))
    expect(code).toMatch(/^CHOOSE_/u)
    expect(choices.length).toBeGreaterThan(0)
    expect(suggested).toMatchObject({ format: 'png', width: 64 })
    const first = await convert(lif, suggested)
    const second = await convert(lif, { format: 'png', width: 64, choose: 'suggested' })
    expect(Buffer.compare(first.bytes, second.bytes)).toBe(0)
    expect(second.recipe).toEqual(first.recipe)
  })

  /** The settled recipe and what it leaves out, before the engine runs. */
  const chosen = async (path: string, recipe: ConvertRecipe) => {
    const { input, options } = await localInput(path, {})
    return withInput(input, options, (session) => chooseImage(session, recipe, {}), discover)
  }
  const containers = 'tests/fixtures/scientific-containers'

  it('takes the scan of a slide and names the pictures beside it', async () => {
    const { recipe, changes } = await chosen(`${containers}/joints.bif`, { format: 'png' })
    expect(recipe).toEqual({ format: 'png', dataset: 0 })
    expect(changes).toEqual([
      { code: 'DATASETS_DROPPED', message: expect.stringContaining('The output holds image 0.') },
    ])
    // Two scans need a choice, with the picture of the whole glass listed as well.
    const error = await failure(chosen(`${containers}/areas.scn`, { format: 'png' }))
    expect(error).toMatchObject({
      code: 'CHOOSE_DATASET',
      choices: [{ size: [20, 18] }, { size: [12, 8] }, { size: [16, 16] }],
      suggested: { format: 'png', dataset: 0 },
    })
  })

  it('asks for every open axis and checks the given ones', async () => {
    const path = `${containers}/channels.scn`
    const format = 'png'
    await expect(chosen(path, { format })).rejects.toMatchObject({
      code: 'CHOOSE_PLANE',
      choices: [
        { axis: 'channel', length: 2 },
        { axis: 'z', length: 2 },
      ],
      suggested: { format, at: { z: 1 }, channel: 0 },
    })
    const { recipe, changes } = await chosen(path, { format, at: { z: 0 }, channel: 1 })
    expect(recipe).toMatchObject({ at: { z: 0 }, channel: 1 })
    expect(codes({ changes })).toContain('PLANES_DROPPED')
    await expect(chosen(path, { format, at: { q: 0 } })).rejects.toThrow('Unknown axis "q"')
    await expect(chosen(path, { format, channel: 2 })).rejects.toThrow('Use 0 or 1.')
    await expect(chosen(path, { format, dataset: 7 })).rejects.toThrow('"dataset"')
    const accepted = await chosen(path, { format, choose: 'suggested' })
    expect(accepted.recipe).toMatchObject({ at: { z: 1 }, channel: 0 })
    expect(accepted.changes[0]?.message).toContain('Nothing was chosen')
  })

  it('tells a single line of values from an image, and asks once for a stack', async () => {
    const array = (shape: readonly number[], columns = 'False') => {
      const text = `{'descr': '<f4', 'fortran_order': ${columns}, 'shape': (${shape.join()},), }`
      const values = new Float32Array(shape.reduce((product, length) => product * length, 1))
      const head = [Uint8Array.of(0x93, 78, 85, 77, 80, 89, 1, 0, 118, 0), text.padEnd(117), '\n']
      return new File([...head, values], 'values.npy')
    }
    await expect(convert(array([50]), { format: 'png' })).rejects.toMatchObject({
      code: 'NOT_AN_IMAGE',
    })
    // An empty list can also mean an image that the reader cannot decode.
    const { input, options } = await localInput(`${containers}/channels.scn`, {})
    const choose = (session: Session) => {
      if (session.opened.kind !== 'native') throw new Error('Expected a native document')
      const document = { ...session.opened.document, datasets: [] }
      return chooseImage(
        { ...session, opened: { ...session.opened, document } },
        { format: 'png' },
        {},
      )
    }
    const empty = withInput(input, options, choose, discover)
    await expect(empty).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
    await expect(convert(array([4, 5, 6]), { format: 'png' })).rejects.toMatchObject({
      message: 'This image has more than one plane. Set "at.axis0" to 0, 1, 2 or 3.',
      suggested: { axes: ['axis2', 'axis1'], at: { axis0: 2 } },
    })
    // The picture does not depend on the order in which NumPy stored the samples.
    for (const columns of ['False', 'True']) {
      const { input, options } = await localInput(array([5, 6], columns), {})
      const choose = (session: Session) => chooseImage(session, { format: 'npy' }, {})
      const { recipe } = await withInput(input, options, choose, discover)
      expect(recipe).toMatchObject({ axes: ['axis1', 'axis0'] })
    }
  })

  it('treats 16-bit gray as measured values and names the opt-in for HEIC', async () => {
    const gray = await raw(3).toColourspace('grey16').png().toBuffer()
    const { kind, recipe } = await convert(gray, { format: 'png' })
    expect(kind).toBe('values')
    expect(recipe.range).toHaveLength(2)
    const heic = Buffer.from('0000001866747970686569630000000068656963', 'hex')
    await expect(
      convert(Buffer.concat([heic, Buffer.alloc(64)]), { format: 'png' }),
    ).rejects.toThrow('purejsimage/codecs/experimental/heic')
  })
})

it.each(['maxWorkingBytes', 'maxDecodedBytes'] as const)(
  'reports the byte limit behind the canvas pixel cap for %s',
  async (limit) => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
    const limits = { maxPixels: 100000, [limit]: 1024 }
    const recipe = { format: 'png', width: 8 } as const
    await expect(convert(png, recipe, { limits })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: expect.stringContaining(limit),
      details: { stage: 'decode', limit, unit: 'bytes', allowed: 1024, required: 16384 },
    })
    await expect(
      convert(png, recipe, { limits: { ...limits, [limit]: 16384 } }),
    ).resolves.toMatchObject({ width: 8 })
  },
)

it.each(['maxWorkingBytes', 'maxDecodedBytes'] as const)(
  'converts a TIFF after raising %s to each value that an error gives',
  async (limit) => {
    const file = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'red' } })
      .toColourspace('cmyk')
      .tiff({ compression: 'none' })
      .toBuffer()
    let allowed = 1024
    for (let tries = 0; tries < 3; tries++) {
      const limits = { maxPixels: 100000, [limit]: allowed }
      try {
        const { width } = await convert(file, { format: 'png', width: 8 }, { limits })
        expect([width, tries]).toEqual([8, 2])
        return
      } catch (error) {
        if (!(error instanceof ImageError)) throw error
        expect(error.details).toMatchObject({ limit, allowed, unit: 'bytes' })
        allowed = error.details?.required ?? 0
      }
    }
    throw new Error('The values in the errors were not enough')
  },
)

it('checks a forced ENVI reader against the file signature before advising a companion', async () => {
  const options = { name: 'photo.jpg', reader: 'envi' }
  const message = (await inspect(files.jpeg, options)).message
  expect(message).toContain('inspect without "reader"')
  await expect(convert(files.jpeg, { format: 'png' }, options)).rejects.toThrow(message)
})

describe('convert command', () => {
  let folder = ''
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-convert-'))
    await writeFile(join(folder, 'photo.jpg'), files.turned)
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))
  const { signal } = new AbortController()
  const run = (...args: string[]) => convertCommand(args, signal)

  it('passes upload flags to the recipe and options for both calls', async () => {
    const args = [
      join(folder, 'photo.jpg'),
      join(folder, 'flag.png'),
      '--metadata',
      'none',
      '--color',
      'keep',
      '--describe',
      '--verify',
    ]
    const stop = new Error('received')
    const receive = vi.fn(async () => {
      throw stop
    })
    const host = { ...nodeHost, convert: receive, explainConvert: receive }
    for (const flags of [[], ['--explain']]) {
      await expect(convertWith(host, [...args, ...flags], signal)).rejects.toBe(stop)
      expect(receive).toHaveBeenLastCalledWith(
        args[0],
        expect.objectContaining({ format: 'png', metadata: 'none', color: 'keep' }),
        expect.objectContaining({ describe: true, verify: true }),
      )
    }
  })

  it('collects verified data files and refuses a folder or a managed sink before writing', async () => {
    const input = join(folder, 'photo.jpg')
    const output = join(folder, 'checked.npy')
    const target = join(folder, 'checked.zarr')
    await expect(run(input, target, '--verify')).rejects.toThrow('.zarr.zip')
    await expect(run(input, output, '--verify', '--max-managed-bytes', '10000')).rejects.toThrow(
      'sink',
    )
    expect(await readdir(folder)).not.toContain('checked.zarr')
    try {
      const result = await run(input, output, '--verify')
      expect(result).toMatchObject({
        checks: expect.arrayContaining([expect.objectContaining({ name: 'decodes', ok: true })]),
      })
      expect((await readFile(output)).toString('ascii', 1, 6)).toBe('NUMPY')
    } finally {
      await rm(output, { force: true })
    }
  })

  it('reports the input error before refusing a reader with a memory limit', async () => {
    const empty = join(folder, 'empty.jpg')
    const text = join(folder, 'text.txt')
    const envi = join(folder, 'data.hdr')
    await writeFile(empty, '')
    await writeFile(text, 'plain words')
    await writeFile(envi, 'ENVI\nsamples = 4\n')
    for (const [input, code, reason] of [
      [join(folder, 'missing.jpg'), 'INVALID_INPUT', 'There is no file'],
      [folder, 'INVALID_INPUT', 'is a folder'],
      [empty, 'UNSUPPORTED_FORMAT', 'The file is empty. Choose an image or check the download.'],
      [text, 'UNSUPPORTED_FORMAT', 'This looks like text.'],
      [envi, 'UNSUPPORTED_OPERATION', 'no managed memory bound'],
    ] as const) {
      const args = [input, join(folder, 'unused.jpg'), '--width', '40']
      await expect(run(...args, '--max-managed-bytes', '90000000')).rejects.toMatchObject({
        code,
        message: expect.stringContaining(reason),
        details: { bytesWritten: 0 },
      })
    }
  })

  it('names flags for a photo selection and for a managed resize', async () => {
    const args = [join(folder, 'photo.jpg'), join(folder, 'bad.jpg')]
    await expect(run(...args, '--page', '1')).rejects.toThrow(
      'Use --page only for PDF files. In other files set --frame to a page or --dataset',
    )
    await expect(run(...args, '--max-base64-bytes', '1')).rejects.toThrow('--max-base64-bytes')
    await expect(
      run(...args, '--width', '40', '--max-managed-bytes', '4000000', '--max-bytes', '900'),
    ).rejects.toThrow('No path fits --max-managed-bytes (4000000). A sink needs 5183569 bytes.')
  })

  it('prints the plan without creating an output', async () => {
    const output = join(folder, 'plan.jpg')
    const args = [join(folder, 'photo.jpg'), output, '--width', '40', '--explain']
    const reply = answered(await run(...args), args, basename)
    expect(reply.exitCode).toBe(0)
    expect(JSON.parse(reply.stdout)).toMatchObject({ output, plan: { width: 40, height: 60 } })
    expect(await readdir(folder)).not.toContain('plan.jpg')
  })

  it.each(['0', '1.5', '9007199254740992'])(
    'rejects --max-managed-bytes %s before opening a file',
    async (value) => {
      await expect(run('missing', 'unused.jpg', '--max-managed-bytes', value)).rejects.toThrow(
        '--max-managed-bytes',
      )
    },
  )

  it.each([1, 1000, 262144, 1579109, 3676261])(
    'gives one usable retry at a budget of %i',
    async (allowed) => {
      const input = join(folder, `plain-${allowed}.jpg`)
      await writeFile(input, files.jpeg)
      const output = join(folder, `retry-${allowed}.jpg`)
      const args = [input, output, '--width', '40', '--max-managed-bytes']
      const error = await failure(run(...args, String(allowed)))
      if (!(error instanceof ImageError)) throw error
      const reply = refused(error, ['convert', ...args, String(allowed)], basename, false, '')
      const plan = await run(...args, String(allowed), '--explain')
      if (!('plan' in plan)) throw new Error('Missing plan')
      const full = plan.plan.managedMemory?.requiredBytes
      if (!full) throw new Error('Missing bound')
      if (error.details?.required === undefined) {
        expect(error.message).toMatch(/at least .*explainConvert/)
        expect(reply.stderr).toContain('--explain')
        expect(reply.stderr).not.toContain('retry with')
      } else {
        expect(error.details.required).toBe(full)
        expect(reply.stderr).toContain(`--max-managed-bytes ${full}`)
      }
      await expect(run(...args, String(full))).resolves.toMatchObject({ width: 40 })
    },
  )

  it('uses the same recipe and file sink for a budgeted plan and write', async () => {
    const photo = join(folder, 'photo.jpg')
    const output = join(folder, 'budget.jpg')
    const args = [photo, output, '--width', '40', '--max-managed-bytes', '8000000']
    const memory = {
      status: 'fits',
      destination: 'sink',
      maxBytes: 8000000,
      requiredBytes: 1234,
      buffers: [],
      reason: 'Fits.',
    } as const
    const host: CommandHost<string | URL> = {
      ...nodeHost,
      async explainConvert(file, recipe, { maxManagedBytes, destination, ...options }) {
        expect([maxManagedBytes, destination]).toEqual([memory.maxBytes, 'sink'])
        expect(recipe).toEqual({ width: 40, format: 'jpeg' })
        return { ...(await explainConvert(file, recipe, options)), managedMemory: memory }
      },
      async convertTo(path, file, recipe, { maxManagedBytes, ...options }) {
        expect(maxManagedBytes).toBe(memory.maxBytes)
        expect(recipe).toEqual({ width: 40, format: 'jpeg' })
        return nodeHost.convertTo(path, file, recipe, options)
      },
      async convert() {
        throw Error('Collected the output')
      },
    }
    const report = await convertWith(host, [...args, '--explain'], signal)
    expect(JSON.parse(answered(report, args, basename).stdout).plan.managedMemory).toEqual(memory)
    expect(await readdir(folder)).not.toContain('budget.jpg')
    const written = await convertWith(host, args, signal)
    expect(written).toMatchObject({ output, width: 40, height: 60 })
    expect(
      same(await readFile(output), (await convert(photo, { width: 40, format: 'jpeg' })).bytes),
    ).toBe(true)
    await expect(convertWith(host, args, signal)).rejects.toThrow('exists already')
  })

  it('discards the staged file when --accept chooses a different extension', async () => {
    const before = await readdir(folder)
    await expect(
      nodeHost.convertTo(
        join(folder, 'wrong.png'),
        join(folder, 'photo.jpg'),
        { accept: ['jpeg'] },
        { signal },
      ),
    ).rejects.toThrow('ends in .png')
    expect(await readdir(folder)).toEqual(before)
  })

  it.each([1234, undefined])(
    'reports a budget refusal with required bytes %s and preserves the error',
    async (required) => {
      const args = ['photo.jpg', 'refused.jpg', '--max-managed-bytes', '1000']
      const details = {
        stage: 'plan',
        limit: 'maxManagedBytes',
        unit: 'bytes',
        allowed: 1000,
        bytesWritten: 0,
        ...(required && { required }),
      } as const
      const reason = new ImageError(
        required ? 'LIMIT_EXCEEDED' : 'UNSUPPORTED_OPERATION',
        'Cannot fit.',
        { details },
      )
      const host = {
        ...nodeHost,
        async convertTo() {
          throw reason
        },
      }
      await expect(convertWith(host, args, signal)).rejects.toBe(reason)
      const result = refused(reason, ['convert', ...args], basename, false, '')
      expect(result.exitCode).toBe(1)
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: reason.code,
        details,
        message: expect.stringContaining(required ? '--max-managed-bytes 1234' : 'No known retry'),
      })
    },
  )

  it('keeps cancellation separate from choices and hides the reason', async () => {
    const controller = new AbortController()
    const reason = new ImageError('CHOOSE_READER', 'private')
    const args = ['source.jpg', 'new.png']
    const host = {
      ...nodeHost,
      async open() {
        controller.abort(reason)
        throw reason
      },
    }
    await expect(convertWith(host, args, controller.signal)).rejects.toBe(reason)
    const result = refused(reason, ['convert', ...args], basename, true, '')
    expect(result.exitCode).toBe(130)
    expect(JSON.parse(result.stderr).error).toEqual({
      code: 'ABORTED',
      message: 'Command cancelled',
    })
  })

  it('refuses to draw a PDF outside the budget', async () => {
    await expect(
      run('missing.pdf', 'new.png', '--max-managed-bytes', '1000'),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      details: { stage: 'plan', allowed: 1000, bytesWritten: 0 },
    })
  })

  it('accepts --background transparent for a logo', async () => {
    const input = join(folder, 'clear-logo.png')
    const output = join(folder, 'clear.webp')
    await writeFile(input, files.clear)
    await run(
      input,
      output,
      '--width',
      '31',
      '--height',
      '31',
      '--fit',
      'contain',
      '--background',
      'transparent',
    )
    expect((await sharp(output).ensureAlpha().raw().toBuffer())[3]).toBe(0)
  })

  it('uses --background for a PNG', async () => {
    const input = join(folder, 'logo.png')
    const output = join(folder, 'white.png')
    await writeFile(input, files.clear)
    const result = await run(input, output, '--background', '#ffffff')
    expect(result).toMatchObject({ changes: [{ code: 'ALPHA_FLATTENED' }] })
    expect((await sharp(output).metadata()).hasAlpha).toBe(false)
  })

  it('writes a new file and never replaces one', async () => {
    const photo = join(folder, 'photo.jpg')
    const output = join(folder, 'small.webp')
    const facts = await run(photo, output, '--width', '40', '--max-bytes', '900')
    if (!('recipe' in facts)) throw new Error('Expected a file')
    expect(facts).toHaveProperty('program.outputs.picture.format', 'webp')
    expect(facts).toMatchObject({ mimeType: 'image/webp', width: 40, height: 60 })
    const written = await readFile(output)
    expect(written.length).toBe(facts.size)
    expect(same(written, (await convert(files.turned, facts.recipe)).bytes)).toBe(true)
    await expect(run(photo, output)).rejects.toThrow('exists already')
    await expect(run(photo, join(folder, 'a.png'), '--format', 'jpeg')).rejects.toThrow(
      'its name ends in .png',
    )
    await expect(run(photo, join(folder, 'a.png'), '--max-pixels', '0')).rejects.toThrow(
      '--max-pixels is 0. Use a whole number of at least 1.',
    )
  })

  it('reports the Base64 limit in the JSON error on standard error', async () => {
    const output = join(folder, 'too-large.png')
    const { bytes } = await convert(files.turned, { format: 'png', width: 20 })
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        'src/analysis/measurements/cli.ts',
        'convert',
        join(folder, 'photo.jpg'),
        output,
        '--width',
        '20',
        '--max-base64-bytes',
        '128',
      ],
      { encoding: 'utf8', timeout: 15_000 },
    )
    expect([status, stdout]).toEqual([1, ''])
    expect(JSON.parse(stderr).error).toEqual({
      code: 'LIMIT_EXCEEDED',
      message: expect.stringContaining('--max-base64-bytes set to 128 (96 file bytes)'),
      details: {
        stage: 'encode',
        limit: 'maxBase64Bytes',
        unit: 'bytes',
        allowed: 128,
        smallest: Buffer.from(bytes).toString('base64').length,
        bytesWritten: 0,
      },
    })
    expect(await readdir(folder)).not.toContain('too-large.png')
  })

  it('asks for a choice with exit code 2 and the suggestion on standard output', () => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['src/analysis/measurements/cli.ts', 'convert', lif, join(folder, 'a.png')],
      { encoding: 'utf8', timeout: 15_000 },
    )
    expect([status, stderr]).toEqual([2, ''])
    expect(JSON.parse(stdout)).toMatchObject({ suggested: { format: 'png' } })
  })
})

it('refuses a picture with a very long side before it plans the work', async () => {
  const header = "{'descr': '|u1', 'fortran_order': False, 'shape': (2000000, 1), }".padEnd(117)
  const file = Buffer.concat([
    Buffer.from([0x93, 78, 85, 77, 80, 89, 1, 0, 118, 0]),
    Buffer.from(`${header}\n`),
    Buffer.alloc(2_000_000, 7),
  ])
  await expect(convertPortable(file, { format: 'png' })).rejects.toThrow(
    /1 x 2000000 pixels, and a side can have 100000\. Choose a smaller region/u,
  )
  // Files that keep the values have no such limit.
  expect((await convertPortable(file, { format: 'npy' })).size).toBe(2_000_128)
})

describe('convert borrowed pixels', () => {
  it('runs the saved program on the same borrowed pixels', async () => {
    const data = new Uint8Array([32, 64, 96, 128, 0, 0, 0, 255, 0, 255])
    const input = { width: 1, height: 2, stride: 6, alpha: 'premultiplied', data } as const
    const result = await convert(input, { format: 'png' })
    if (!result.program) throw Error('Missing program')
    const saved = structuredClone(result.program)
    const { picture } = await replay(input, saved).results()
    expect(picture?.bytes).toEqual(result.bytes)
  })

  it('uses rasterized SVG pixels for a plan, trials and several outputs', async () => {
    const logo = rasterizeSvg(
      '<svg width="16" height="8"><circle cx="8" cy="4" r="4" fill="red"/></svg>',
    )
    const original = logo.data.slice()
    const recipes = { icon: { format: 'webp', width: 8 }, clear: { format: 'png' } } as const
    const options = { describe: true, verify: true }
    const { icon, clear } = await convertMany(logo, recipes, options)
    const plan = await explainConvertMany(logo, recipes, options)
    expect(plan.outputs.icon).toMatchObject({
      width: 8,
      height: 4,
      source: { format: 'raw', hasAlpha: true, bitDepth: 8 },
    })
    expect(plan.managedMemory.status).toBe('unknown')
    expect(icon.source?.unchecked).toBeUndefined()
    expect(same(icon.bytes, (await convert(clear.bytes, recipes.icon)).bytes)).toBe(true)
    expect(icon.checks?.map((item) => item.name)).toContain('decodes')
    const png = await images.fromRaw(logo.data, logo).png().toBuffer()
    expect(same(clear.bytes, png)).toBe(true)
    const recipe = { accept: ['png'], maxBytes: 2000 } as const
    const made = await convert(logo, recipe, options)
    expect(made.unchanged).toBe(false)
    expect(same(made.bytes, png)).toBe(true)
    expect(await explainConvert(logo, recipe, options)).toMatchObject({
      unchanged: false,
      width: 16,
      height: 8,
    })
    await expect(convert(logo, recipes.icon, { maxManagedBytes: 1 << 24 })).rejects.toThrow(
      /no managed memory bound/u,
    )
    expect(logo.data).toEqual(original)
  })

  it('reads padded pixels from the supplied view and leaves them alone', async () => {
    const data = new Uint8ClampedArray(30).fill(101).subarray(2, 26)
    data.set([137, 80, 78, 71, 13, 10, 26, 10])
    const before = data.slice()
    const input = { width: 2, height: 2, stride: 12, data }
    const result = await convert(input, { format: 'png' })
    expect(await sharp(result.bytes).raw().toBuffer()).toEqual(
      Buffer.from([...data.slice(0, 8), ...data.slice(12, 20)]),
    )
    const flat = await convert(input, { format: 'png', background: '#ffffff' })
    expect(codes(flat)).toContain('ALPHA_FLATTENED')
    expect(data).toEqual(before)
    for (const invalid of [
      { width: 0 },
      { stride: 7 },
      { data: data.slice(0, 19) },
      { data: data.slice(0, 22) },
    ]) {
      await expect(
        explainConvert({ ...input, ...invalid }, { format: 'png' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(
      convert({ ...input, colorSpace: 'display-p3' }, { format: 'png', color: 'keep' }),
    ).rejects.toThrow('sRGB')
  })
})
