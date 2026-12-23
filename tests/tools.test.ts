import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/index.ts'
import { findCopies, inspect, locate, openView } from '../src/browser-functions.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { jpegxlCodec } from '../src/codecs/jpegxl.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { tiffCodec } from '../src/codecs/tiff.ts'
import { convert } from '../src/convert/index.ts'
import { pdfReader } from '../src/readers/pdf.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { gsfReader } from '../src/scientific/readers/gsf.ts'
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
      const { next: _next, message: _message, reader, ...facts } = await inspect(file)
      const made = await createInspect(formats)(file)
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
  it('stays small with a map reader and PNG', async () => {
    const { outputFiles } = await page(`
      import { createTools } from './src/tools.ts'
      import { pngCodec } from './src/codec-entries/png.ts'
      import { gsfReader } from './src/scientific/readers/gsf.ts'
      Object.assign(globalThis, createTools({ codecs: [pngCodec], readers: [gsfReader] }))`)
    const [file] = outputFiles
    if (!file) throw new Error('No file')
    expect(gzipSync(file.contents).length).toBeLessThan(332_000)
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
    const [output] = Object.values(metafile.outputs)
    const used = (path: string) => (output?.inputs[path]?.bytesInOutput ?? 0) > 0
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
    expect(used.filter((path) => /^src\/(?:copies|convert|view)\//u.test(path))).toEqual([])
    // Every format of the library is 4 MB.
    expect((await built('createFindCopies')).size).toBeLessThan(700_000)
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
