import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/index.ts'
import { findCopies, inspect, locate, openView } from '../src/browser-functions.ts'
import type { ImageCodec } from '../src/codec.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { jpeg2000Codec } from '../src/codecs/jpeg2000.ts'
import { jpegxlCodec } from '../src/codecs/jpegxl.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { psdCodec } from '../src/codecs/psd.ts'
import { tiffCodec } from '../src/codecs/tiff.ts'
import { convert } from '../src/convert/index.ts'
import { pdfReader } from '../src/readers/pdf.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { dngReader } from '../src/scientific/readers/dng.ts'
import { exrReader } from '../src/scientific/readers/exr.ts'
import { gsfReader } from '../src/scientific/readers/gsf.ts'
import { jp2Reader } from '../src/scientific/readers/jp2.ts'
import { netcdf4Reader } from '../src/scientific/readers/netcdf4.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import {
  createConvert,
  createFindCopies,
  createInspect,
  createLocate,
  createOpenView,
  createTools,
} from '../src/tools.ts'

const [width, height] = [40, 30]
const values = Float32Array.from({ length: width * height }, (_, i) =>
  Math.hypot((i % width) - 20, Math.floor(i / width) - 15) < 8 ? 2 + (i % 7) / 10 : (i % 5) / 10,
)
const map = () => new File([Uint8Array.from(encodeGsf({ width, height, values }))], 'map.gsf')
const tools = createTools({ codecs: [pngCodec], readers: [gsfReader] })

describe('createTools', () => {
  it('gives the results of the short imports', async () => {
    const small = (open: typeof openImage) => open(map()).resize({ width: 20 })
    const [mine, normal] = [small(tools.openImage), small(openImage)]
    expect(await mine.pixels()).toEqual(await normal.pixels())
    const cells = [{ threshold: { above: 1 } }, { objects: {} }]
    const table = await tools.run(map(), { version: 1, steps: cells }).table()
    const expected = await openImage(map()).threshold({ above: 1 }).objects({}).table()
    expect(table.rowCount).toBe(1)
    expect([...table.rows()]).toEqual([...expected.rows()])
    const recipe = { format: 'png', width: 20 } as const
    expect(await tools.convert(map(), recipe)).toEqual(await convert(map(), recipe))
    expect(await tools.convert(mine, { format: 'png' })).toEqual(
      await convert(normal, { format: 'png' }),
    )
  })

  it('opens pictures with a codec and writes with it', async () => {
    const create = { width: 9, height: 7, channels: 3 as const, background: '#336699' }
    const png = await sharp({ create }).png().toBuffer()
    expect(await tools.convert(png, { format: 'png', width: 3 })).toMatchObject({ width: 3 })
    const { data } = await tools.openImage(png).pixels()
    expect(data).toEqual((await openImage(png).pixels()).data)
  })

  it('tells as much about TIFF and JPEG XL as the short imports', async () => {
    const more = createTools({ codecs: [pngCodec, tiffCodec, jpegxlCodec] })
    const create = { width: 9, height: 7, channels: 3 as const, background: '#336699' }
    const tiff = await sharp({ create }).withIccProfile('p3').tiff().toBuffer()
    const made = await more.convert(tiff, { format: 'png' })
    expect(made).toEqual(await convert(tiff, { format: 'png' }))
    expect(made.changes.map(({ code }) => code)).toContain('METADATA_DROPPED')
    // Only the header of this file is read, and it tells that a tone map is needed.
    const hdr = await readFile('tests/fixtures/jpegxl/remediation/pq-12.jxl')
    const reason = 'Choose hdrOutput explicitly with the JPEG XL codec for this HDR image.'
    await expect(more.convert(hdr, { format: 'png' })).rejects.toThrow(reason)
  })

  it('reads the missing values of a NetCDF file as the short imports do', async () => {
    const path = 'tests/fixtures/earth-observation/abi.nc'
    const file = new File([await readFile(path)], 'abi.nc')
    const more = createTools({ codecs: [pngCodec], readers: [netcdf4Reader] })
    const made = await more.convert(file, { format: 'png' })
    expect(made).toEqual(await convert(file, { format: 'png' }))
    expect(made.report).toContain('66.7% of the samples are missing.')
  })

  it('gives the values that a file describes, in their unit', async () => {
    const file = new File([await readFile('tests/fixtures/values/packed.nc')], 'packed.nc')
    const more = createTools({ codecs: [pngCodec], readers: [netcdf4Reader] })
    const image = more.openImage(file)
    const pixels = await image.pixels()
    // Values = 0.005 x number + 290, in K.
    expect([pixels.sampleType, pixels.data[0], pixels.components[0]?.unit]).toEqual([
      'float32',
      287,
      'K',
    ])
    expect(pixels.data).toEqual((await openImage(file).pixels()).data)
    const { data } = await more.openImage(file, { stored: true }).pixels()
    expect(data[0]).toBe(-600)
    const [row] = (await image.statistics().table()).rows()
    expect(row?.max).toBeGreaterThan(287)
    const recipe = { format: 'npy' } as const
    expect(await more.convert(file, recipe)).toEqual(await convert(file, recipe))
  })

  it('makes each short function with the same results', async () => {
    const formats = { codecs: [jpegCodec, pngCodec], readers: [pdfReader] }
    const open = async (path: string, name: string) =>
      new File([await readFile(`docs-astro/public/${path}`)], name)
    const photo = await open('assets/readme/hubble-galaxy.jpg', 'galaxy.jpg')
    const paper = await open('demo-data/app/copies/paper.pdf', 'paper.pdf')
    for (const file of [photo, paper]) {
      // The next step is a command of the whole package, so an app of its own does not name one.
      const { next: _next, can: _can, message: _message, reader, ...facts } = await inspect(file)
      const made = await createInspect(formats)(file)
      expect(made.can).toBeUndefined()
      expect(made).toMatchObject(facts)
      expect(made.reader?.id).toBe(file === paper ? reader?.id : 'purejsimage/codecs/jpeg')
    }

    const recipe = { format: 'png', width: 200 } as const
    expect(await createConvert(formats)(photo, recipe)).toEqual(await convert(photo, recipe))
    const figure = { ...recipe, dataset: 0 }
    expect(await createConvert(formats)(paper, figure)).toEqual(await convert(paper, figure))

    const region = { x: 200, y: 100, width: 300, height: 250 }
    const { bytes } = await convert(photo, { format: 'png', region })
    const crop = new File([Uint8Array.from(bytes)], 'crop.png')
    const found = await createLocate(formats)(crop, { in: photo })
    expect(found).toMatchObject({ answer: 'yes', kind: 'copy' })
    expect(JSON.stringify(found)).toBe(JSON.stringify(await locate(crop, { in: photo })))

    const [mine, normal] = [createFindCopies(formats), findCopies].map((find) =>
      find([photo, paper, crop], { of: crop }),
    )
    expect((await mine)?.places.length).toBeGreaterThan(1)
    expect((await mine)?.places).toEqual((await normal)?.places)

    const view = await createOpenView(formats)({ file: paper, dataset: 0 })
    const other = await openView({ file: paper, dataset: 0 })
    expect(view.overview.bytes).toEqual(other.overview.bytes)
    await Promise.all([view.close(), other.close()])
  }, 30_000)

  it('keeps managed budgets on the full conversion entry', async () => {
    const single = createConvert({ codecs: [jpegCodec] })
    const options = { name: 'photo.jpg', maxManagedBytes: 8388608 }
    await expect(single(new Uint8Array(), { format: 'jpeg' }, options)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      details: { limit: 'maxManagedBytes' },
    })
  })

  it('names what is missing', async () => {
    const jpeg = await sharp({
      create: { width: 9, height: 7, channels: 3, background: '#336699' },
    })
      .jpeg()
      .toBuffer()
    await expect(tools.openImage(jpeg)).rejects.toThrow(
      'This app has no codec or reader that opens this JPEG file. Pass one in "codecs" or "readers".',
    )
    await expect(tools.convert(jpeg, { format: 'png' })).rejects.toThrow('this JPEG file')
    await expect(tools.convert(map(), { format: 'webp' })).rejects.toThrow(
      'There is no WebP encoder. Pass its codec in "codecs".',
    )
    await expect(tools.openImage(map(), { reader: 'purejsimage/envi' })).rejects.toThrow(
      'This app has no reader "purejsimage/envi".',
    )
    await expect(tools.openImage(new Uint8Array(100))).rejects.toThrow(
      'This app has no codec or reader that opens this file.',
    )
    await expect(createLocate({ codecs: [pngCodec] })(jpeg, { in: jpeg })).rejects.toThrow(
      'This app has no codec or reader that opens this JPEG file.',
    )
    // A chain brings its own steps and formats.
    const chain = tools.openImage(map()).blur({ sigma: 1 })
    expect((await createConvert()(chain, { format: 'npy' })).bytes.length).toBeGreaterThan(4 * 1200)
    expect(() => createInspect({ formats: [] } as object)).toThrow(
      'Unknown createInspect option "formats"',
    )
    // @ts-expect-error A plural is easy to forget.
    expect(() => createTools({ codec: pngCodec })).toThrow('Unknown createTools option "codec"')
  })
})

/** One file, as an app that has no server for its parts. */
const page = (contents: string) =>
  build({
    stdin: { contents, resolveDir: process.cwd() },
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'esnext',
    write: false,
    metafile: true,
  })

describe('an app in one file', () => {
  it('leaves the steps of a chain to its own host in a convert bundle', async () => {
    const { metafile } = await page("export { convert } from './src/convert/index.ts'")
    const [output] = Object.values(metafile.outputs)
    expect(output?.inputs['src/blocks/resize/kernel.ts']?.bytesInOutput).toBeGreaterThan(0)
    expect(output?.inputs['src/blocks/kernels.ts']).toBeUndefined()
  })

  it('stays small with a map reader and PNG', async () => {
    const { outputFiles, metafile } = await page(`
      import { createTools } from './src/tools.ts'
      import { pngCodec } from './src/codec-entries/png.ts'
      import { gsfReader } from './src/scientific/readers/gsf.ts'
      Object.assign(globalThis, createTools({ codecs: [pngCodec], readers: [gsfReader] }))`)
    const [file] = outputFiles
    if (!file) throw new Error('No file')
    // HTTP validators do not need the tables for hashing the whole file.
    const [output] = Object.values(metafile.outputs)
    expect(output?.inputs['src/source-identity.ts']).toBeUndefined()
    expect(output?.inputs['src/inspect/session.ts']).toBeUndefined()
    expect(metafile.inputs['src/inspect/browser-formats.ts']).toBeUndefined()
    expect(gzipSync(file.contents).length).toBeLessThan(350_000)
    expect(file.text).not.toMatch(/\bimport\(/u)
  })

  it.each([
    ['createTools', 'src/tools.ts', 'src/tools-parts.ts', 50],
    ['createConvert', 'src/tools/convert.ts', 'src/tools/convert-parts.ts', 20],
    ['createInspect', 'src/tools/inspect.ts', 'src/tools/inspect-parts.ts', 5],
    ['createLocate', 'src/tools/locate.ts', 'src/tools/locate-parts.ts', 10],
    ['createOpenView', 'src/tools/view.ts', 'src/tools/view-parts.ts', 10],
    ['createFindCopies', 'src/tools/copies.ts', 'src/tools/copies-parts.ts', 10],
  ] as const)('%s imports every part that it would load later', async (name, start, list, some) => {
    const { metafile, outputFiles } = await page(`
      import { ${name} } from './${start}'
      Object.assign(globalThis, { made: ${name}() })`)
    expect(outputFiles[0]?.text).not.toMatch(/\bimport\(/u)
    expect(
      Object.keys(metafile.inputs).filter((path) => path.startsWith('src/pdf-pages/')),
    ).toEqual([])
    const [output] = Object.values(metafile.outputs)
    const used = (path: string) => (output?.inputs[path]?.bytesInOutput ?? 0) > 0
    if (name === 'createTools' || name === 'createConvert') {
      expect(used('src/variants.ts')).toBe(false)
      expect(used('src/explain.ts')).toBe(false)
    }
    const imports = (path: string, late: boolean) =>
      (metafile.inputs[path]?.imports ?? [])
        .filter(({ kind }) => (kind === 'dynamic-import') === late)
        .map((item) => item.path)
    const direct = new Set<string>([start])
    for (const path of direct) for (const next of imports(path, false)) direct.add(next)
    const late = Object.keys(metafile.inputs)
      .filter(used)
      .flatMap((path) => imports(path, true))
    expect(late.length).toBeGreaterThan(some)
    const missing = new Set(late.filter((path) => used(path) && !direct.has(path)))
    expect([...missing], `Add these to ${list}`).toEqual([])
  })

  it('has only the functions and formats that it uses', async () => {
    const files = async (contents: string) => {
      const { metafile, outputFiles } = await page(contents)
      const [output] = Object.values(metafile.outputs)
      const used = Object.entries(output?.inputs ?? {}).filter(
        ([, { bytesInOutput }]) => bytesInOutput,
      )
      return { size: outputFiles[0]?.contents.length ?? 0, used: used.map(([path]) => path) }
    }
    const jpeg = "import { jpegCodec } from './src/codec-entries/jpeg.ts'"
    const built = (name: string) =>
      files(`${jpeg}
        import { ${name} } from './src/tools.ts'
        Object.assign(globalThis, { made: ${name}({ codecs: [jpegCodec] }) })`)
    // These are small tables and checks, not readers.
    const other =
      /codecs\/(?:avif|jpegxl|webp|gif|tiff)-(?!errors|exif|signature)|readers\/(?!tiff-bridge)|\/geo\//u
    const names = ['createInspect', 'createLocate', 'createOpenView', 'createFindCopies'] as const
    for (const name of names) {
      const { used } = await built(name)
      expect(
        used.filter((path) => other.test(path)),
        name,
      ).toEqual([])
      expect(used.filter((path) => /blocks\/(?:objects|threshold|text)\//u.test(path))).toEqual([])
    }
    const { used } = await built('createLocate')
    // A sheet keeps to the size that models take, and that is a small table.
    expect(
      used.filter((path) => /^src\/(?:copies|convert|view)\/(?!model-sizes)/u.test(path)),
    ).toEqual([])
    // Every format of the library is 4 MB. A search needs no other codec.
    const copies = await built('createFindCopies')
    expect(copies.size).toBeLessThan(500_000)
    expect(
      [...used, ...copies.used].filter((path) => /codecs\/png|entries\/png/u.test(path)),
    ).toEqual([])
  })
})

it('opens packed gray TIFF with both the reader and the codec', async () => {
  const file = new File([await readFile('tests/fixtures/color/gray2.tif')], 'gray2.tif')
  const both = createTools({ readers: [tiffReader], codecs: [tiffCodec] })
  expect(await both.openImage(file).pixels()).toEqual(await openImage(file).pixels())
  await expect(both.openImage(file, { reader: 'purejsimage/tiff' })).rejects.toMatchObject({
    code: 'UNSUPPORTED_FORMAT',
  })
})

it('takes the reader ids that inspect prints', async () => {
  const picture = new File([await readFile('tests/fixtures/color/gray2.png')], 'gray2.png')
  const { reader } = await inspect(picture)
  const own = await createInspect({ codecs: [pngCodec] })(picture, { reader: reader?.id ?? '' })
  expect([reader?.id, own.status, own.image]).toEqual([
    'purejsimage/png',
    'open',
    { ...(await inspect(picture)).image },
  ])
  const tiff = new File([await readFile('tests/fixtures/color/gray2.tif')], 'gray2.tif')
  const only = createInspect({ codecs: [tiffCodec] })
  const refused = await only(tiff, { reader: 'purejsimage/tiff' })
  expect(refused.message).toContain('set "reader" to "purejsimage/codecs/tiff"')
  expect((await only(tiff, { reader: 'purejsimage/codecs/tiff' })).status).toBe('open')
})

it('recognizes PDF from the header alone', () => {
  const pdf: boolean = pdfReader.recognizes(new TextEncoder().encode('%PDF-1.7\n'))
  expect(pdf).toBe(true)
})

it('keeps the camera warning for a file named as a camera raw file', async () => {
  const file = new File([await readFile('tests/fixtures/pdf/rotated.pdf')], 'picture.cr3')
  expect((await inspect(file)).message).toContain('CR3 camera raw files need a camera converter.')
})

const cases = [
  { paths: ['pdf/rotated.pdf', 'pdf/mirror.pdf'], codecs: [], readers: [pdfReader] },
  { paths: ['dng/sensor.dng', 'dng/preview.dng'], codecs: [], readers: [dngReader] },
  { paths: ['exr/rgb.exr', 'exr/rgba.exr'], codecs: [], readers: [exrReader] },
  {
    paths: ['psd/layer-name-emoji.psd', 'psd/transparentbg-gimp.psd'],
    codecs: [psdCodec],
    readers: [],
  },
  {
    paths: ['values/signed.jp2', 'htj2k/tiny.jhc'],
    codecs: [jpeg2000Codec],
    readers: [jp2Reader],
  },
  { paths: ['color/gray.jxl', 'color/gray2.jxl'], codecs: [jpegxlCodec], readers: [] },
  {
    paths: ['color/gray2.tif', 'cog/classic-deflate-rgb-nodata.tif'],
    codecs: [tiffCodec],
    readers: [tiffReader],
  },
]

for (const { paths, codecs, readers } of cases) {
  it.each(paths)('opens %s the same way in one file and with lazy imports', async (path) => {
    const formats = { codecs: [...codecs, pngCodec], readers }
    const file = new File(
      [await readFile(`tests/fixtures/${path}`)],
      path.slice(path.indexOf('/') + 1),
    )
    // Choose a page when there are two and a layer when there is no merged picture.
    const choice =
      path === 'pdf/mirror.pdf'
        ? { page: 2 }
        : path === 'psd/layer-name-emoji.psd'
          ? { dataset: 2 }
          : {}
    const input = { file, ...choice }
    // The CLI suggestions are available only in the full library.
    const { next: _next, can: _can, message, ...facts } = await inspect(input)
    const { message: note, ...local } = await createInspect(formats)(input)
    expect(local).toEqual(facts)
    expect(local.status).toBe('open')
    if (facts.dng) expect(note).toContain('camera preview')
    if (note) expect(message).toContain(note)
    const recipe = { format: 'png', ...choice } as const
    expect(await createConvert(formats)(file, recipe)).toEqual(await convert(file, recipe))
    const made = createTools(formats)
    const pixels = await made.openImage(input).pixels()
    expect(pixels).toEqual(await openImage(input).pixels())
    if (path === 'dng/preview.dng') {
      // Pillow read the embedded JPEG. tifffile read the first sensor value.
      expect(pixels.data.slice(0, 3)).toEqual(Uint8Array.of(254, 0, 0))
      const sensor = await made.openImage({ file, dataset: 0 }).pixels()
      expect(sensor.data[0]).toBe(1024)
    }
    const overview = async (open: typeof openView) => {
      const view = await open(input, { maxEdge: 64 })
      try {
        const { toFile, fromFile, ...picture } = view.overview
        const origin = toFile(0, 0)
        return { ...picture, origin, first: fromFile(origin.x, origin.y) }
      } finally {
        await view.close()
      }
    }
    expect(await overview(createOpenView(formats))).toEqual(await overview(openView))
    const copies = await createFindCopies(formats)([file])
    expect(copies.files.length).toBeGreaterThan(0)
    expect(copies).toEqual(await findCopies([file]))
  })
}

it('uses a new picture format through the public options alone', async () => {
  const size = { width: 80, height: 80 }
  const data = Uint8Array.from({ length: 80 * 80 }, (_, i) => (i * 97) ^ Math.floor((i * i) / 2347))
  const codec: ImageCodec = {
    format: 'swatch',
    mimeTypes: ['image/x-swatch'],
    minimumBytes: 4,
    detect: (header) => header.length === 4 && header.every((n) => n === 42),
    metadata: async () => ({
      ...size,
      format: 'swatch',
      mimeType: 'image/x-swatch',
      hasAlpha: false,
      channels: 1,
      bitDepth: 8,
    }),
    createDecoder: async () => ({
      ...size,
      pixelFormat: 'gray8',
      capabilities: {
        sequential: true,
        regionDecode: false,
        scaledDecode: false,
        progressive: false,
      },
      async *decode() {
        yield { ...size, x: 0, y: 0, stride: 80, format: 'gray8', data }
      },
    }),
  }
  const file = new File([Uint8Array.of(42, 42, 42, 42)], 'sample.swatch')
  const formats = { codecs: [codec, pngCodec] }
  const made = createTools(formats)
  expect(await createInspect(formats)(file)).toMatchObject({ status: 'open', format: 'swatch' })
  expect((await made.openImage(file).pixels()).data).toEqual(data)
  expect((await made.run(file, { version: 1, steps: [] }).pixels()).data).toEqual(data)
  const recipe = { format: 'png' } as const
  const expected = await convert(file, recipe, formats)
  expect(await made.convert(file, recipe)).toEqual(expected)
  expect(await createConvert(formats)(file, recipe)).toEqual(expected)
  const view = await createOpenView(formats)(file)
  try {
    expect(view).toMatchObject(size)
  } finally {
    await view.close()
  }
  const copies = await createFindCopies(formats)([file])
  expect(copies.files[0]).toMatchObject({ ...size, format: 'swatch' })
  expect(await createLocate(formats)(file, { in: file })).toMatchObject({ answer: 'yes' })
})

it('keeps the two existing orientations when the caller names the TIFF reader', async () => {
  const data = await sharp({
    create: { width: 9, height: 7, channels: 3, background: '#336699' },
  })
    .withMetadata({ orientation: 6 })
    .tiff({ compression: 'none' })
    .toBuffer()
  const options = { reader: 'tiff' }
  const made = createTools({ readers: [tiffReader], codecs: [tiffCodec] })
  expect(await openImage(data, options).pixels()).toMatchObject({ width: 9, height: 7 })
  expect(await made.openImage(data, options).pixels()).toMatchObject({ width: 7, height: 9 })
})
