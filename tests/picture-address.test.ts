import { readdirSync, readFileSync } from 'node:fs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { builtIn } from '../src/blocks/check.ts'
import * as root from '../src/index.ts'
import {
  convert,
  convertMany,
  explainConvert,
  inspect,
  locate,
  openImage,
  openView,
  run,
} from '../src/index.ts'
import { geoCandidates } from '../src/inspect/geo.generated.ts'
import * as inspection from '../src/inspect/node.ts'
import { extract, preview, readPoint } from '../src/inspect/node.ts'
import { scientificBrowserReaderCatalog } from '../src/scientific/browser-reader-catalog.ts'
import { MemorySource } from '../src/source.ts'
import { rows } from './helpers/picture-matrix.ts'
import { mixed } from './support/exr.ts'
import { readNpy } from './support/programs/read-values.ts'

const pixels = (bytes: Uint8Array) => sharp(bytes).ensureAlpha().raw().toBuffer()
it.concurrent.each(rows)(
  'uses the same $name picture in all calls',
  async ({ name, address, unclear, values }) => {
    const a = await address()
    const info = await inspect(a)
    expect(info.status).toBe('open')
    if (name === 'PSD layer' || name === 'PDF figure')
      expect(info.message).toContain(`openImage({ file, dataset: ${info.datasets[0]?.index} })`)
    if (name === 'PDF page') expect(info.message).toContain('openImage({ file, page: 1 })')
    const [png, preview] = await Promise.all([convert(a, { format: 'png' }), inspection.preview(a)])
    const expected = await pixels(png.bytes)
    expect((await pixels(preview.bytes)).equals(expected)).toBe(true)
    const image = openImage(a)
    const width = Math.max(1, Math.floor(png.width * 0.8)),
      height = Math.max(1, Math.floor(png.height * 0.8))
    const box = { x: png.width - width, y: png.height - height, width, height }
    const part = image.region(box)
    const cropped = {
      bytes: await sharp(png.bytes)
        .extract({ left: box.x, top: box.y, width, height })
        .png()
        .toBuffer(),
    }
    const found = await locate(cropped.bytes, { in: a })
    if (unclear) expect(found.answer, unclear).toBe('unclear')
    else {
      expect(found.answer).toBe('yes')
      if (found.answer === 'yes') expect(found.corners[0]?.x).toBeCloseTo(box.x, 0)
    }
    const copies = await root.findCopies([a.file], { of: a })
    const listed = await root.findCopies([a], { of: a })
    expect(listed.failed).toEqual([])
    expect(listed.places[0]?.picture).toEqual(a)
    expect(copies.failed).toEqual([])
    const place = copies.places.find(
      (p) =>
        p.picture.file === a.file &&
        Object.entries(a).every(([key, value]) => Reflect.get(p.picture, key) === value),
    )
    if (!place) throw new Error(`${name} was missing. ${copies.notes.join(' ')}`)
    expect(place.same).toBe(1)
    const matched = await convert(place.picture, { format: 'png' })
    expect((await pixels(matched.bytes)).equals(expected)).toBe(true)
    const view = await openView(place.picture, { background: '#000000' })
    expect([view.width, view.height]).toEqual([png.width, png.height])
    if (!values && view.overview.mimeType === 'image/png') {
      // A small picture is enlarged by a whole number. Look at the middle of each large pixel.
      const large = view.overview.width / png.width
      const raw = (bytes: Uint8Array) =>
        sharp(bytes).flatten({ background: '#000000' }).toColourspace('srgb').raw().toBuffer()
      const [seen, shown] = await Promise.all([raw(view.overview.bytes), raw(png.bytes)])
      const middle = Math.floor(large / 2)
      const wrong = shown.some((value, i) => {
        const [x, y] = [Math.floor(i / 3) % png.width, Math.floor(i / 3 / png.width)]
        const at = (y * large + middle) * view.overview.width + x * large + middle
        return seen[at * 3 + (i % 3)] !== value
      })
      expect(wrong).toBe(false)
    }
    await view.close()
    const align = values ? {} : { align: 'auto' as const }
    const [left, copy, webp] = await Promise.all([
      image.compare({ with: png.bytes, ...align }).table(),
      image.file(),
      part.file({ format: 'webp', lossless: true }),
    ])
    expect((await pixels(copy.bytes)).equals(expected)).toBe(true)
    const right = await root
      .openImage(png.bytes)
      .compare({ with: a, ...align })
      .table()
    expect(left.row(0).different).toBe(right.row(0).different)
    // Three pixels of the map contain a no-data component. The PNG keeps
    // those bytes but loses the missing-value marker.
    if (!values) expect(left.row(0).different).toBe(name === 'GeoTIFF' ? 3 / 256 : 0)
    // A selected region has its own display range for measured values.
    const pngPart = values ? await convert(a, { region: box, format: 'png' }) : cropped
    expect((await pixels(webp.bytes)).equals(await pixels(pngPart.bytes))).toBe(true)
  },
)

it('accounts for every registered reader and public operation', () => {
  // Other formats use the same photo and plane paths. Their individual inputs and
  // exceptions live in blocks-every-format and analysis-every-format.
  expect(rows.map((row) => row.name)).toEqual([
    'JPEG',
    'PDF page',
    'PDF figure',
    'PSD picture',
    'PSD layer',
    'OpenEXR',
    'OpenEXR channel',
    'HTJ2K',
    'GeoTIFF',
    'DICOM',
    'DNG',
    'DNG sensor',
  ])
  const names = readFileSync('tests/fixtures/analysis-formats.txt', 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .slice(1)
    .map((line) => line.split(' ')[0])
  const codecs = readdirSync('src/codec-entries', { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !['all.ts', 'web.ts'].includes(f))
    .map(
      (f) =>
        'codecs/' +
        f
          .slice(0, -3)
          .replaceAll('\\', '/')
          .replace('experimental/heic', 'heif')
          .replace('jpeg2000', 'jp2'),
    )
  const registered = [...geoCandidates, ...scientificBrowserReaderCatalog].map((r) =>
    r.id.slice('purejsimage/'.length),
  )
  // Updating the format list alone must not hide a new reader from this table.
  expect([scientificBrowserReaderCatalog.length, geoCandidates.length, codecs.length]).toEqual([
    140, 36, 16,
  ])
  expect([...registered, ...codecs].sort()).toEqual(names.sort())
  expect(readdirSync('src/readers').filter((f) => f.endsWith('.ts'))).toEqual(['pdf.ts'])
  // Program runners and inventory helpers do not take an individual picture selection.
  expect(
    Object.keys(root)
      .filter((k) => /^[a-z]/u.test(k))
      .sort(),
  ).toEqual([
    'convert',
    'convertMany',
    'createImageLibrary',
    'defaultImageLimits',
    'explainConvert',
    'findCopies',
    'inspect',
    'locate',
    'openImage',
    'openView',
    'pixelBytesPerPixel',
    'pixelStorage',
    'run',
    'runMany',
  ])
  expect(Object.keys(inspection).sort()).toEqual([
    'InspectionError',
    'extract',
    'inspect',
    'openInspection',
    'preview',
    'readPoint',
    'scan',
    'scanDirectory',
    'scanToFile',
    'selectInput',
    'thumbnailSelection',
  ])
  // Every step taking a second image goes through Chain.add.
  expect(
    Object.entries(builtIn)
      .filter(([, block]) =>
        Object.values(block.parameters).some(
          (field) =>
            field.type === 'image' ||
            field.type === 'images' ||
            (field.type === 'array' && field.items === 'image'),
        ),
      )
      .map(([name]) => name)
      .sort(),
  ).toEqual([
    'calculate',
    'compare',
    'mask',
    'match',
    'matchColor',
    'merge',
    'montage',
    'objects',
    'overlay',
  ])
})

const file = 'tests/fixtures/exr/rgb.exr'
const red = { file, channel: 'R' }

it('passes the same channel through inspection, conversion, programs and numeric reads', async () => {
  const picture = { file: mixed(), channel: 'diffuse.R' }
  const value = await readPoint(picture, { x: 1, y: 1 })
  expect(value).toMatchObject({ value: 4, selection: { dataset: 2 } })
  expect((await openImage(picture).pixels()).data[3]).toBe(4)
  expect((await inspect(red)).status).toBe('open')
  const region = { x: 1, y: 1, width: 1, height: 1 }
  expect(readNpy((await extract(picture, { region })).npy).data[0]).toBe(4)
  expect((await preview(red)).selection?.fixed).toHaveLength(1)
  const png = await convert(red, { format: 'png' })
  expect((await convert(file, { channel: 'R', format: 'png' })).bytes).toEqual(png.bytes)
  expect((await convertMany(red, { small: { format: 'png' } })).small.bytes).toEqual(png.bytes)
  expect((await explainConvert(red, { format: 'png' })).width).toBe(png.width)
  expect((await convert(picture, { format: 'npy', region })).width).toBe(1)
})

it('rejects choices in two places before reading either picture', async () => {
  const a = { file: 'missing', dataset: 0 }
  const double = /address.*dataset.*options.*channel/
  expect(() => openImage(a, { channel: 'R' })).toThrow(double)
  for (const call of [
    () => convert(a, { channel: 'R' }),
    () => preview(a, { channel: 0 }),
    () => extract(a, { channel: 0 }),
    () => readPoint(a, { channel: 0, x: 1, y: 1 }),
    () => locate(red, { in: a, whole: { channel: 'R' } }),
    () => locate(a, { in: red, part: { channel: 'R' } }),
  ])
    await expect(call()).rejects.toThrow(double)
  await expect(inspect(red, { dataset: 0 })).rejects.toThrow(/address.*channel.*options.*dataset/)
})

it('keeps second files outside saved programs, including a named axis and path', async () => {
  const bytes = Uint8Array.from(readFileSync(file))
  const first = openImage(red)
  for (const source of [
    file,
    bytes,
    bytes.buffer,
    new Blob([bytes]),
    new File([bytes], 'test.exr'),
    new MemorySource(bytes),
  ]) {
    const chain = first.compare({ with: { file: source, channel: 'R' } })
    expect(chain.toJSON().steps[0]).toMatchObject({
      compare: { with: { open: { file: 'with', channel: 'R' } } },
    })
    expect((await chain.table()).row(0).different).toBe(0)
  }
  const saved = first.compare({ with: red }).toJSON()
  expect((await run(file, saved, { inputs: { with: bytes } }).table()).row(0).different).toBe(0)
  expect((await first.overlay({ with: red }).pixels()).components).toHaveLength(3)
})

it('keeps single channel samples and distinguishes pictures from measured values', async () => {
  const data = await openImage('tests/fixtures/exr/0-f4.exr').pixels()
  expect(data.sampleType).toBe('float32')
  expect(data.report).toContain('OpenEXR channel values')
  expect(data.data[1]).toBeCloseTo(0.13)
  const rgb = await openImage(file).pixels()
  expect([...rgb.data]).toEqual([255, 188, 0, 188, 99, 0])
  expect(rgb.report).toContain('0 EV')
  const dng = 'tests/fixtures/dng/sensor.dng'
  const sensor = { file: dng, dataset: 0 }
  expect((await openImage(dng).pixels()).report).toContain('Developed DNG')
  expect((await preview(dng)).reader).toBe('purejsimage/codecs/dng-raw')
  expect((await preview(sensor)).reader).toBe('purejsimage/dng')
  expect((await convert(sensor, { format: 'png' })).report).toContain('sensor values')
  expect(readNpy((await convert(dng, { format: 'npy' })).bytes).data[1]).toBe(1041)
})

it('gives a call for RGB and checks the selected plane when inspecting an address', async () => {
  expect((await inspect(file)).message).toContain('openImage(file)')
  expect((await inspect(red)).selection?.fixed).toEqual([
    expect.objectContaining({ axis: 'channel', index: 2 }),
  ])
  await expect(inspect({ file, channel: 'unknown' })).rejects.toThrow(/channel/)
})
it('selects a TIFF component for point reads, NPY, preview and a saved program', async () => {
  const a = { file: 'tests/fixtures/cog/classic-deflate-rgb-nodata.tif', component: 1 }
  expect((await readPoint(a, { x: 0, y: 0 })).value).toBe(64)
  expect(readNpy((await extract(a)).npy).data[0]).toBe(64)
  expect((await preview(a)).selection?.component).toBe(1)
  const chain = openImage(a)
  expect((await chain.pixels()).data[0]).toBe(64)
  expect(chain.toJSON().open?.component).toBe(1)
})

it('uses the same component of a color photo for preview and conversion', async () => {
  const png = await convert(file, { format: 'png' })
  const address = { file: png.bytes, component: 1 }
  expect((await inspect(address)).message).toContain('openImage(address)')
  const shown = await preview(address)
  expect(shown.selection?.component).toBe(1)
  const channel = await openImage(address).pixels()
  expect([...channel.data]).toEqual([188, 99])
  expect([...(await openImage(shown.bytes).pixels()).data]).toEqual([...channel.data])
  await expect(inspect(red, { channel: 0 })).rejects.toThrow(/address.*channel.*options.*channel/)
})
