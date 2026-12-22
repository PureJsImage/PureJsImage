import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/index.ts'
import { jpegxlCodec } from '../src/codecs/jpegxl.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { tiffCodec } from '../src/codecs/tiff.ts'
import { convert } from '../src/convert/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { gsfReader } from '../src/scientific/readers/gsf.ts'
import { netcdf4Reader } from '../src/scientific/readers/netcdf4.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { createTools } from '../src/tools.ts'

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
    expect(row?.maximum).toBeGreaterThan(287)
    const recipe = { format: 'npy' } as const
    expect(await more.convert(file, recipe)).toEqual(await convert(file, recipe))
  })

  it('names what is missing', async () => {
    const jpeg = await sharp({
      create: { width: 9, height: 7, channels: 3, background: '#336699' },
    })
      .jpeg()
      .toBuffer()
    await expect(tools.openImage(jpeg)).rejects.toThrow(
      'createTools has no codec or reader that opens this JPEG file. Pass one in "codecs" or "readers".',
    )
    await expect(tools.convert(jpeg, { format: 'png' })).rejects.toThrow('this JPEG file')
    await expect(tools.convert(map(), { format: 'webp' })).rejects.toThrow(
      'There is no WebP encoder. Pass its codec in "codecs".',
    )
    await expect(tools.openImage(map(), { reader: 'purejsimage/envi' })).rejects.toThrow(
      'createTools has no reader "purejsimage/envi".',
    )
    await expect(tools.openImage(new Uint8Array(100))).rejects.toThrow(
      'createTools has no codec or reader that opens this file.',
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
    expect(gzipSync(file.contents).length).toBeLessThan(320 * 1000)
    expect(file.text).not.toMatch(/\bimport\(/u)
  })

  it('imports every part that the short imports load later', async () => {
    const { metafile } = await page(`
      import { createTools } from './src/tools.ts'
      Object.assign(globalThis, createTools())`)
    const [output] = Object.values(metafile.outputs)
    const used = (path: string) => (output?.inputs[path]?.bytesInOutput ?? 0) > 0
    const imports = (path: string, late: boolean) =>
      (metafile.inputs[path]?.imports ?? [])
        .filter(({ kind }) => (kind === 'dynamic-import') === late)
        .map((item) => item.path)
    const direct = new Set(['src/tools.ts'])
    for (const path of direct) for (const next of imports(path, false)) direct.add(next)
    const late = Object.keys(metafile.inputs)
      .filter(used)
      .flatMap((path) => imports(path, true))
    expect(late.length).toBeGreaterThan(50)
    const missing = new Set(late.filter((path) => used(path) && !direct.has(path)))
    expect([...missing], 'Add these to src/tools-parts.ts').toEqual([])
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
