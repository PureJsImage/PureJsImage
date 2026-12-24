import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import type { PixelsResult as BrowserPixels } from '../src/browser.ts'
import { convert, inspect, openImage, openView, type PixelsResult } from '../src/index.ts'
import { smallTiff } from './helpers/small-tiff.ts'
import { stackTiff } from './helpers/stack-tiff.ts'

const pages = 'packages/tiff/test/pages.tif'

it('lists upright page sizes and shows each page at its own depth', async () => {
  // packages/tiff/test/make-pages.py writes the scan and prints the Pillow RGB hashes.
  const file = await readFile(pages)
  const sizes = [
    { frame: 0, width: 30, height: 20, bitDepth: 8 },
    { frame: 1, width: 20, height: 30, bitDepth: 8 },
    { frame: 2, width: 12, height: 9, bitDepth: 8 },
    { frame: 3, width: 30, height: 20, bitDepth: 1 },
  ]
  const expected = [
    '96725c8c0ddb48401e079460e5997e112a0910ad95959a6e1528f6d3f682b1bc',
    'b86074f8f5694b4c5c85333430f00c58cbb74ba9400ec9581c4b099285adc0a9',
    '17326959dfc7bbbd2f803fde18ef3a2929ce0ad0752ba41573b0e97f3e87c8f1',
    'a14594329a7d053a08de07a16f13563df4b9d4f4600333333c1ff546e226d4c6',
  ]
  expect((await inspect(file)).datasets[0]?.frameSizes).toEqual(sizes)
  for (const { frame, width, height, bitDepth } of sizes) {
    expect((await inspect(file, { frame })).image).toMatchObject({
      displayWidth: width,
      displayHeight: height,
      bitDepth,
    })
    const output = await convert(file, { format: 'png', frame })
    expect(output.report).toContain(`page ${frame + 1}`)
    const pixels: PixelsResult = await openImage(output.bytes).pixels()
    const { data, components }: BrowserPixels = pixels
    const rgb = Uint8Array.from({ length: width * height * 3 }, (_, i) =>
      Number(data[components.length === 1 ? Math.floor(i / 3) : i]),
    )
    expect(createHash('sha256').update(rgb).digest('hex')).toBe(expected[frame])
    const view = await openView(file, { frame, maxEdge: 64 })
    expect([view.width, view.height]).toEqual([width, height])
    await view.close()
  }
  const raw = await openImage(file, {
    reader: 'tiff',
    dataset: 2,
    region: { x: 7, y: 8, width: 11, height: 2 },
  }).pixels()
  expect([...raw.data]).toEqual([...new Uint8Array(11), ...new Uint8Array(11).fill(1)])
})

it('bounds the list and reuses the directory of a File within its read limits', async () => {
  const bytes = stackTiff(25, 16, (i, row) => row.fill(i))
  const file = new File([bytes], 'scan.tif')
  const first = await inspect(file)
  expect(first.datasets[0]?.frameSizes).toHaveLength(8)
  const again = await inspect(file)
  expect(again.reads?.reads).toBeLessThan(first.reads?.reads ?? 0)
  expect((await inspect(file, { limits: { maxMetadataReads: 2 } })).status).toBe('limit-exceeded')
  const output = await convert(file, { format: 'png', frame: 24 })
  expect((await openImage(output.bytes).pixels()).data[0]).toBe(24)
  await expect(convert(file, { format: 'png', dataset: 24 })).rejects.toThrow(/frame.*0 to 24/)
})

it('keeps the sizes and samples of different series across reads of one Blob', async () => {
  const bytes = await readFile('tests/fixtures/datasets/sizes.tif')
  const file = new Blob([bytes])
  const expected = await inspect(file)
  const signal = new AbortController()
  const one = await convert(file, { format: 'png', dataset: 1 }, { signal: signal.signal })
  signal.abort()
  expect((await inspect(file)).datasets).toEqual(expected.datasets)
  expect((await convert(file, { format: 'png', dataset: 1 })).bytes).toEqual(one.bytes)
  expect((await convert(file, { format: 'png', dataset: 0 })).width).toBe(24)
})

it('shows RGB from the JPEG scan and keeps the fourth component available', async () => {
  const file = 'tests/fixtures/cog/classic-jpeg-rgb-nir.tif'
  const { bytes, report } = await convert(file, { format: 'png', dataset: 0 })
  expect(report).toMatch(/RGB.*leaves out one extra sample.*"component" to 3/)
  const picture = await openImage(bytes).pixels()
  const view = await openView(file, { maxEdge: 64 })
  expect(view.notes.join()).toContain('leaves out one extra sample')
  const reference = await openView(bytes, { maxEdge: 64 })
  expect(view.overview.bytes).toEqual(reference.overview.bytes)
  await reference.close()
  await view.close()
  expect((await inspect(file)).message).toContain('extra sample')
  const native = await openImage(file, { reader: 'tiff' }).pixels()
  expect(picture.data).toEqual(native.data.filter((_, i) => i % 4 !== 3))
  const band = await convert(file, { format: 'png', component: 3, range: [0, 255] })
  expect((await openImage(band.bytes).pixels()).data).toEqual(
    native.data.filter((_, i) => i % 4 === 3),
  )
})

it.each([
  [2, 1],
  [5, 1],
  [2, 2],
  [5, 2],
] as const)(
  'omits an unmarked sample for photometric %i with %i bytes per sample',
  async (photo, bytesPerSample) => {
    const channels = photo === 2 ? 4 : 5
    const values = [10, 20, 30, 40, 50]
      .slice(0, channels)
      .concat([50, 60, 70, 80, 90].slice(0, channels))
    const samples = Uint8Array.from(
      bytesPerSample === 1 ? values : values.flatMap((value) => [value, value]),
    )
    const file = smallTiff({
      width: 2,
      height: 1,
      channels,
      bytesPerSample,
      samples,
      planar: bytesPerSample === 2,
    })
    const tag = new DataView(file.buffer, file.byteOffset)
    const directory = tag.getUint32(4, true)
    // Change only PhotometricInterpretation. ExtraSamples is absent.
    tag.setUint16(directory + 2 + 4 * 12 + 8, photo, true)
    const { bytes, report } = await convert(file, { format: 'png' })
    expect(report).toContain('leaves out one extra sample')
    // Pillow converts the first four CMYK samples of each pixel to these RGB values.
    const scale = bytesPerSample === 1 ? 1 : 257
    expect([...(await openImage(bytes).pixels()).data]).toEqual(
      photo === 2 ? [10, 20, 30, 50, 60, 70].map((n) => n * scale) : [207, 198, 190, 141, 134, 127],
    )
    tag.setUint16(directory + 2 + 4 * 12 + 8, 1, true)
    await expect(convert(file, { format: 'png' })).rejects.toMatchObject({
      code: 'CHOOSE_COMPONENT',
    })
  },
)

it('explains a short strip and identifies a selected PSD layer', async () => {
  const colors = await readFile('tests/fixtures/program-checks/colors.tif')
  await expect(convert(colors.subarray(0, 900), { format: 'png' })).rejects.toMatchObject({
    code: 'TRUNCATED_INPUT',
    message: expect.stringMatching(/cut off.*whole file/),
  })
  const psd = 'tests/fixtures/psd/layer-name-emoji.psd'
  expect((await convert(psd, { format: 'png', dataset: 2 })).report).toContain(
    'layer 0 "👽" ("dataset" 2)',
  )
  await expect(convert(psd, { format: 'png' })).rejects.toThrow(/layer 0 "👽"/)
})
