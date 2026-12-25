import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { type TestContext, test } from 'node:test'
import { openTiff, tiffToImages } from '@purejsimage/tiff'
import { convert } from 'purejsimage'
import { pixelsOf, same, sha256 } from '../../shared/test/pixels.ts'

const root = new URL('../../../', import.meta.url)
const file = (path: string) => new URL(path, root).pathname
const pages = file('packages/tiff/test/pages.tif')
const heights = file('tests/fixtures/program-checks/holes.tif')
const colors = file('tests/fixtures/program-checks/colors.tif')
const stack = file('tests/fixtures/program-checks/stack.tif')
const sizes = file('tests/fixtures/datasets/sizes.tif')

async function open(t: TestContext, ...args: Parameters<typeof openTiff>) {
  const tiff = await openTiff(...args)
  t.after(() => tiff.close())
  return tiff
}

/** An option that TypeScript would refuse. */
const unknown = (options: object) => options

test('pages keep their own size, type and orientation', async (t) => {
  const tiff = await open(t, pages)
  assert.deepEqual(tiff.images, [
    { image: 0, width: 30, height: 20, type: 'uint8', channels: 3 },
    { image: 1, width: 20, height: 30, type: 'uint8', channels: 3 },
    { image: 2, width: 12, height: 9, type: 'uint8', channels: 1 },
    { image: 3, width: 30, height: 20, type: 'uint1', channels: 1 },
  ])
  // make-pages.py prints these. They are the RGB pixels that Pillow reads.
  const pillow = [
    '96725c8c0ddb48401e079460e5997e112a0910ad95959a6e1528f6d3f682b1bc',
    'b86074f8f5694b4c5c85333430f00c58cbb74ba9400ec9581c4b099285adc0a9',
    '17326959dfc7bbbd2f803fde18ef3a2929ce0ad0752ba41573b0e97f3e87c8f1',
    'a14594329a7d053a08de07a16f13563df4b9d4f4600333333c1ff546e226d4c6',
  ]
  for (const [image, expected] of pillow.entries()) {
    const { width, height, data, components } = await pixelsOf((await tiff.toImage(image)).bytes)
    assert.deepEqual([width, height], [tiff.images[image]?.width, tiff.images[image]?.height])
    const rgb = Uint8Array.from({ length: width * height * 3 }, (_, i) =>
      Number(data[components.length === 3 ? i : Math.floor(i / 3)]),
    )
    assert.equal(sha256(rgb), expected, `image ${image}`)
  }
  assert.match((await tiff.toImage(1)).notes.join(), /Turned upright/)
})

test('values are the ones that tifffile reads', async (t) => {
  const height = await open(t, heights)
  assert.deepEqual(height.images, [
    { image: 0, width: 240, height: 180, type: 'float32', channels: 1 },
  ])
  const values = await height.values(0)
  assert.deepEqual([values.width, values.height, values.sampleType], [240, 180, 'float32'])
  assert.deepEqual(values.components[0]?.missing, [-9999])
  // tifffile.imread(path).tobytes()
  assert.equal(
    sha256(values.data),
    '549d21379fe04def4f9ef63d19d5be8fb06fba5e494980ed1488f5d99e37228c',
  )
  const color = await open(t, colors)
  assert.deepEqual([color.images[0]?.type, color.images[0]?.channels], ['uint16', 3])
  assert.equal(
    sha256((await color.values(0)).data),
    '0b2b27d4eb79cdc024325400304984eac61f2c1bc6bf862d50e7471ffc80c68c',
  )
  const region = { x: 100, y: 90, width: 3, height: 2 }
  const part = await height.values(0, { region })
  assert.deepEqual([part.width, part.height, part.data.length], [3, 2, 6])
  assert.equal(part.data[0], values.data[90 * 240 + 100])
})

test('range chooses black and white, and the notes say what the picture shows', async (t) => {
  const nuclei = await open(t, file('docs-astro/public/demo-data/app/nuclei.tif'))
  const image = await nuclei.toImage(0, { range: [200, 1000] })
  const shown = (await pixelsOf(image.bytes)).data
  const stored = (await nuclei.values(0)).data
  // tifffile.imread(path).tobytes()
  assert.equal(sha256(stored), 'aef81188964e0212c2d63e94e08f6e92b534609b82963856c887e9f013784710')
  const wrong = shown.findIndex((value, i) => {
    const gray = Math.min(1, Math.max(0, (Number(stored[i]) - 200) / 800)) * 255
    return Math.abs(Number(value) - gray) > 0.5
  })
  assert.equal(wrong, -1)
  assert.match(image.notes.join(), /Values from 200 to 1000 are shown as black to white/)
  // numpy.percentile(values, [1, 99]) is [142, 1153].
  const { notes, bytes } = await nuclei.toImage(0)
  assert.match(notes.join(), /Values from 142 to 1153 are shown as black to white/)
  const core = await convert(file('docs-astro/public/demo-data/app/nuclei.tif'), {
    format: 'png',
  })
  same(bytes, core.bytes)
  const color = await (await open(t, colors)).toImage(0)
  assert.equal((await pixelsOf(color.bytes)).sampleType, 'uint16')
})

test('a stack is one image for each plane', async (t) => {
  const tiff = await open(t, stack)
  assert.equal(tiff.images.length, 10)
  assert.deepEqual(tiff.images[0]?.at, { z: 0, channel: 0 })
  assert.deepEqual(tiff.images[1]?.at, { z: 1, channel: 0 })
  assert.deepEqual(tiff.images[8]?.at, { z: 3, channel: 1 })
  // tifffile: asarray()[1, 3] of the axes C, Z, Y, X
  assert.equal(
    sha256((await tiff.values(8)).data),
    '099ce82c1763358f1cf654ef7c408cd667bda40edc2a7b8eb567768d92f8d0c6',
  )
  const { notes } = await tiff.toImage(8)
  assert.doesNotMatch(notes.join(), /holds one plane/)
  const both = await open(t, sizes)
  assert.deepEqual(
    both.images.map(({ width, height, type }) => [width, height, type]),
    [
      [24, 18, 'uint16'],
      [10, 9, 'uint8'],
    ],
  )
})

test('tiffToImages converts the chosen images one by one', async () => {
  const seen = []
  for await (const { image, width, mimeType } of tiffToImages(pages, { width: 15, format: 'webp' }))
    seen.push([image, width, mimeType])
  assert.deepEqual(seen, [
    [0, 15, 'image/webp'],
    [1, 15, 'image/webp'],
    [2, 12, 'image/webp'],
    [3, 15, 'image/webp'],
  ])
  const only = []
  for await (const { image } of tiffToImages(pages, { images: [2] })) only.push(image)
  assert.deepEqual(only, [2])
})

test('bytes, a Blob and a File give the same picture', async (t) => {
  const bytes = await readFile(pages)
  const { bytes: expected } = await (await open(t, pages)).toImage(2)
  const buffer = new Uint8Array(bytes).buffer
  for (const input of [bytes, buffer, new Blob([bytes]), new File([bytes], 'a.tif')])
    same((await (await open(t, input)).toImage(2)).bytes, expected)
})

test('errors say what to do', async (t) => {
  const tiff = await open(t, pages)
  for (const image of [-1, 4, 1.5]) {
    const expected = { code: 'INVALID_INPUT', message: /has no image .+Use a number from 0 to 3/ }
    await assert.rejects(tiff.toImage(image), expected)
    await assert.rejects(tiff.values(image), expected)
  }
  await assert.rejects(
    tiff.toImage(0, unknown({ frame: 2 })),
    /Remove "frame"\. The first argument/,
  )
  await assert.rejects(tiff.toImage(0, unknown({ window: 2 })), /Use "range"/)
  const bands = await open(t, file('tests/fixtures/cog/classic-jpeg-rgb-nir.tif'))
  // Core 0.30 asks for a component. A newer core also shows the RGB picture.
  const rgb = await bands.toImage(0).catch((error: unknown) => {
    assert(error instanceof Error && /Set "component" to 0, 1, 2 or 3/.test(error.message))
    return undefined
  })
  if (rgb) assert.match(rgb.notes.join(), /RGB.*leaves out one extra sample/)
  assert.equal((await bands.toImage(0, { component: 3 })).width, 20)

  await assert.rejects(openTiff('/nowhere/scan.tif'), /There is no file at "\/nowhere\/scan\.tif"/)
  await assert.rejects(openTiff(file('docs-astro/public/demo-data/app/pdf/sample.pdf')), {
    code: 'UNSUPPORTED_FORMAT',
    message: 'This file is PDF and not TIFF. Use openPdf from @purejsimage/pdf.',
  })
  await assert.rejects(openTiff((await tiff.toImage(0)).bytes), /This file is PNG and not TIFF/)
  const whole = await readFile(colors)
  await assert.rejects(openTiff(whole.subarray(0, 6)), {
    name: 'ImageError',
    message: /TIFF|cut off/,
  })
  await assert.rejects(async () => (await open(t, whole.subarray(0, 900))).toImage(0), {
    code: 'TRUNCATED_INPUT',
  })
})

test('limits refuse a large file or image before the work', async (t) => {
  for (const path of [heights, pages])
    await assert.rejects(openTiff(path, { limits: { maxInputBytes: 100 } }), {
      code: 'LIMIT_EXCEEDED',
      message: /maxInputBytes \(100\)/,
    })
  // Image 0 of the first file has 600 pixels in color. That of the second has 432 of 16 bits.
  for (const [path, limits, message] of [
    [pages, { maxPixels: 599 }, /600 pixels\. Raise maxPixels \(599\)/],
    [pages, { maxDecodedBytes: 1799 }, /1800 decoded bytes\. Raise maxDecodedBytes \(1799\)/],
    [sizes, { maxPixels: 431 }, /432 pixels\. Raise maxPixels \(431\)/],
    [sizes, { maxDecodedBytes: 863 }, /864 decoded bytes\. Raise maxDecodedBytes \(863\)/],
  ] as const) {
    const tiff = await open(t, path, { limits })
    for (const work of [tiff.toImage(0), tiff.values(0)])
      await assert.rejects(work, { code: 'LIMIT_EXCEEDED', message })
  }
  const small = await open(t, sizes, { limits: { maxPixels: 90 } })
  assert.equal((await small.values(1)).data.length, 90)
  const exact = await open(t, sizes, { limits: { maxPixels: 432, maxDecodedBytes: 864 } })
  assert.equal((await exact.values(0)).data.length, 432)
})

test('a signal and close() end the work', async (t) => {
  const reason = new Error('Enough')
  await assert.rejects(openTiff(pages, { signal: AbortSignal.abort(reason) }), reason)
  const tiff = await open(t, heights)
  await assert.rejects(tiff.toImage(0, { signal: AbortSignal.abort(reason) }), reason)
  const running = tiff.toImage(0)
  tiff.close()
  await assert.rejects(running, /This TIFF is closed\. Open it again/)
  await assert.rejects(tiff.toImage(0), /This TIFF is closed/)
  await assert.rejects(tiff.values(0), /This TIFF is closed/)
})
