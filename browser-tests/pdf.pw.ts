import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { bits, page as maskPage, region, segment, sharedPdf } from '../tests/helpers/jbig2.ts'
import { draw, gray, inkFigure, pdf, streamObject } from '../tests/helpers/pdf.ts'
import { thinInk } from '../tests/helpers/pdf-ink.ts'
import { inverse, jpegPdf, solidJpeg } from '../tests/helpers/pdf-jpeg.ts'
import { inkSamples } from '../tests/helpers/pdf-tint.ts'
import { loadBundles } from './load-bundles.ts'

declare const pdfReader: typeof import('../src/readers/pdf.ts')

test('opens a scanned PDF page from a local File', async ({ page, baseURL }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/browser.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const url = new URL('/pdf.html', baseURL).href
  await page.route(url, (r) => r.fulfill({ contentType: 'text/html', body: '' }))
  await page.route('**/pdf.js', (r) =>
    r.fulfill({ contentType: 'text/javascript', body: outputFiles[0]?.text ?? '' }),
  )
  await page.goto(url)
  const lab = pdf(
    draw,
    gray(
      '\x80\xb0\xa0\x70\x60\x58',
      '/ColorSpace [/Lab <</WhitePoint[.9642 1 .82491]/Range[-128 127 -128 127]>>]',
    ),
  )
  const pixelsOf = (file: Uint8Array) =>
    page.evaluate(
      async (bytes) => {
        const path = '/pdf.js'
        const { openImage }: typeof import('purejsimage/browser') = await import(path)
        const pixels = await openImage({ file: Uint8Array.from(bytes), dataset: 0 }).pixels()
        return [...pixels.data]
      },
      [...file],
    )
  const jpeg = await sharp({ create: { width: 2, height: 1, channels: 3, background: 'black' } })
    .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
    .toBuffer()
  const direct = streamObject(
    '/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace/DeviceRGB' +
      '/Filter/DCTDecode/DecodeParms<</ColorTransform 0>>',
    jpeg.toString('latin1'),
  )
  expect(await pixelsOf(pdf(draw, direct))).toEqual([0, 128, 128, 0, 128, 128])
  const ycck = readFileSync('tests/fixtures/pdf/ycck-plane.jpg')
  const tools = await page.evaluate(
    async (bytes) => {
      const path = '/pdf.js'
      const {
        inspect,
        convert,
        openView,
        locate,
        findCopies,
      }: typeof import('purejsimage/browser') = await import(path)
      const file = new File([Uint8Array.from(bytes)], 'photo.pdf')
      const report = await inspect(file)
      const view = await openView({ file, dataset: 0 }, { maxEdge: 64 })
      const size = view.overview.bytes.length
      await view.close()
      const png = new File(
        [Uint8Array.from((await convert(file, { dataset: 0, format: 'png' })).bytes)],
        'copy.png',
      )
      const match = await locate(png, { in: file, whole: { dataset: 0 } })
      const copies = await findCopies([file, png])
      return [report.datasetCount, size > 0, match.answer, copies.links.length > 0]
    },
    [...jpegPdf(ycck, inverse, undefined, [], 129, 137)],
  )
  expect(tools).toEqual([1, true, 'yes', true])
  const tint = pdf(
    draw,
    gray(
      '\0\xff',
      '/ColorSpace [/Separation /Spot /DeviceGray <</FunctionType 2/Domain[0 1]/Range[.2 .8]/N 1>>]',
    ),
  )
  expect(await pixelsOf(tint)).toEqual([51, 51, 51, 204, 204, 204])
  expect(await pixelsOf(inkSamples()[5])).toEqual([51, 0, 255, 128, 3, 128])
  expect(await pixelsOf(lab)).toEqual([198, 79, 68, 0, 120, 170])
  expect((await pixelsOf(jpegPdf(solidJpeg([255, 0, 0, 0])))).slice(0, 3)).toEqual([0, 173, 239])
  expect(await pixelsOf(inkFigure())).toEqual([69, 175, 218, 7, 72, 117, 49, 51, 116, 223, 232, 10])
  for (const input of [
    pdf(),
    pdf(
      draw,
      gray(
        deflateSync(Uint8Array.of(1, 0, 255)).toString('latin1'),
        '/Filter/FlateDecode/DecodeParms<</Columns 2/Predictor 15>>',
      ),
    ),
    pdf(
      `/DeviceRGB cs 0 0 0 sc ${draw}`,
      streamObject('/Subtype/Image/Width 2/Height 1/ImageMask true', '\x40'),
    ),
    sharedPdf(),
    sharedPdf(true),
    pdf(draw, gray('\0\0', '/SMask 6 0 R /Mask[0 0]'), '', [gray('\xff\0')]),
  ]) {
    const answer = await page.evaluate(
      async (bytes) => {
        const path = '/pdf.js'
        const { inspect, convert }: typeof import('purejsimage/browser') = await import(path)
        const file = new File([Uint8Array.from(bytes)], 'scan.pdf')
        const header = await inspect(file)
        const png = await convert(file, { page: 1, format: 'png' })
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(png.bytes)]))
        const ctx = new OffscreenCanvas(2, 1).getContext('2d')
        if (!ctx) throw new Error('Missing canvas')
        ctx.drawImage(bitmap, 0, 0)
        return [header.pdf?.pageCount, ...ctx.getImageData(0, 0, 2, 1).data]
      },
      [...input],
    )
    expect(answer).toEqual([1, 0, 0, 0, 255, 255, 255, 255, 255])
  }
})

test('applies the mask before shrinking a PDF page', async ({ page }) => {
  await loadBundles(page, { pdfReader: 'src/readers/pdf.ts' })
  const mask = streamObject('/Subtype/Image/Width 2/Height 1/ImageMask true', '\x40')
  const file = pdf(draw, gray('\x80', '/BitsPerComponent 1/Mask 6 0 R'), '', [mask])
  const jpeg = await sharp(Buffer.of(255, 0), { raw: { width: 2, height: 1, channels: 1 } })
    .toColourspace('b-w')
    .jpeg({ quality: 100 })
    .toBuffer()
  const text = streamObject(
    '/Subtype/Image/Width 2/Height 1/Filter/JBIG2Decode/ImageMask true',
    Buffer.from([
      ...maskPage(),
      ...segment(2, 38, [...region(), 1, ...bits('0000100101')]),
    ]).toString('latin1'),
  )
  const photo = pdf(draw, gray(jpeg.toString('latin1'), '/Filter/DCTDecode/Mask 6 0 R'), '', [text])
  for (const input of [file, photo]) {
    const result = await page.evaluate(
      async (bytes) => {
        const doc = await pdfReader.openPdf(Uint8Array.from(bytes))
        const scan = await doc.select({ page: 1 })
        for await (const block of scan.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          resolutionLevel: 1,
        }))
          return [...block.data]
      },
      [...input],
    )
    expect(result).toEqual([255, 255, 255])
  }
})

test('keeps thin black lines in a small PDF scan', async ({ page }) => {
  await loadBundles(page, { pdfReader: 'src/readers/pdf.ts' })
  const colors = await page.evaluate(
    async (bytes) => {
      const doc = await pdfReader.openPdf(Uint8Array.from(bytes))
      const scan = await doc.select({ page: 1 })
      const values = []
      for (const resolutionLevel of [1, 2, 3]) {
        for await (const block of scan.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          resolutionLevel,
        })) {
          const scale = 1 << resolutionLevel
          values.push(block.data[((64 * block.width + 32) / scale) * 3])
        }
      }
      return values
    },
    [...(await thinInk())],
  )
  expect(colors).toEqual([128, 128, 128])
})
