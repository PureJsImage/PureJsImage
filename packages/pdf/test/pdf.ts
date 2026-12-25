import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { type TestContext, test } from 'node:test'
import { openPdf, pdfToImages } from '@purejsimage/pdf'
import { convert, openImage } from 'purejsimage'
import { openPdfPages } from 'purejsimage/pdf-pages'
import { gray, objects, pdf as onePicture, streamObject } from '../../../tests/helpers/pdf.ts'
import { same } from '../../shared/test/pixels.ts'

const root = new URL('../../../', import.meta.url)
const path = new URL('docs-astro/public/demo-data/app/pdf/sample.pdf', root).pathname
const psd = new URL('tests/fixtures/format-check/ordinary_normal.psd', root).pathname

async function open(t: TestContext, ...args: Parameters<typeof openPdf>) {
  const pdf = await openPdf(...args)
  t.after(() => pdf.close())
  return pdf
}

/** An option that TypeScript would refuse. */
const unknown = (options: object) => options

/** One page with lines of Helvetica, a font that is not in the file. */
const words = (...lines: string[]) =>
  objects([
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Count 1/Kids[3 0 R]>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Resources<</Font<</F 5 0 R>>>>/Contents 4 0 R>>',
    streamObject(
      '',
      lines.map((line, i) => `BT /F 12 Tf 10 ${80 - 20 * i} Td (${line}) Tj ET`).join(' '),
    ),
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
  ])

test('a page has the pixels of the core call, in every format', async (t) => {
  const pdf = await open(t, path)
  assert.deepEqual(pdf.pages, [
    { page: 1, width: 612, height: 792, rotation: 0 },
    { page: 2, width: 612, height: 792, rotation: 0 },
  ])
  const image = await pdf.toImage(2, { width: 300 })
  assert.deepEqual(
    [image.width, image.height, image.mimeType, image.notes],
    [300, 389, 'image/png', []],
  )
  const paper = await openPdfPages(path)
  const drawn = await paper.draw(2, { width: 300 })
  same(image.bytes, (await convert(drawn, { format: 'png' })).bytes)
  for (const format of ['jpeg', 'webp', 'avif'] as const) {
    const { bytes, mimeType } = await pdf.toImage(2, { height: 100, format, quality: 60 })
    assert.equal(mimeType, `image/${format}`)
    assert.equal((await openImage(bytes).pixels()).height, 100)
  }
})

test('a page looks like the drawing of Poppler', async (t) => {
  // pdftoppm 26.01 -r 72 -f 1 -l 1 -x 60 -y 40 -W 220 -H 120 -png sample.pdf
  const other = await openImage(new URL('poppler.png', import.meta.url).pathname).pixels()
  const pdf = await open(t, path)
  const { bytes } = await pdf.toImage(1, { region: { x: 60, y: 40, width: 220, height: 120 } })
  const ours = await openImage(bytes).pixels()
  assert.equal(ours.data.length, other.data.length)
  let sum = 0
  for (let i = 0; i < ours.data.length; i++)
    sum += Math.abs(Number(ours.data[i]) - Number(other.data[i]))
  // A picture that is moved by one pixel differs by 10.
  assert(sum / ours.data.length < 0.5, `${sum / ours.data.length}`)
})

test('size, region and background', async (t) => {
  const pdf = await open(t, path)
  const size = async (options: Parameters<typeof pdf.toImage>[1]) => {
    const { width, height } = await pdf.toImage(1, options)
    return [width, height]
  }
  assert.deepEqual(await size({}), [612, 792])
  assert.deepEqual(await size({ scale: 0.5 }), [306, 396])
  assert.deepEqual(await size({ width: 300, height: 300 }), [232, 300])
  assert.deepEqual(await size({ width: 100, height: 300 }), [100, 130])
  const region = { x: 60, y: 50, width: 200, height: 40 }
  assert.deepEqual(await size({ width: 600, region }), [200, 40])
  const { bytes } = await pdf.toImage(1, { scale: 0.1, background: [255, 0, 0] })
  assert.deepEqual([...(await openImage(bytes).pixels()).data.slice(0, 3)], [255, 0, 0])
})

test('words have places, and a found place is a region of the page', async (t) => {
  const pdf = await open(t, words('Limit 30 dBm', 'Measured power 23.41 dBm'))
  const { text, lines, width } = await pdf.text(1, { width: 400 })
  assert.equal(text, 'Limit 30 dBm\nMeasured power 23.41 dBm')
  assert.deepEqual([width, lines[1]?.length], [400, 4])
  const { places, notes } = await pdf.find('power 23.41', { width: 400 })
  assert.deepEqual(notes, [])
  assert.equal(places.length, 1)
  const [place] = places
  assert(place)
  assert.deepEqual([place.page, place.line], [1, 'Measured power 23.41 dBm'])
  const found = await pdf.toImage(place.page, { width: 400, region: place.box })
  assert.deepEqual([found.width, found.height], [place.box.width, place.box.height])
  const { data } = await openImage(found.bytes).pixels()
  assert(data.some((value) => Number(value) < 80))
  assert.deepEqual((await pdf.find('23.4')).places, [])
  await assert.rejects(pdf.find(' '), /Give the words to find/)
  await assert.rejects(pdf.find('power', { width: -1 }), /positive width/)
})

test('a part of another number is not found, and a sign is told', async (t) => {
  for (const [find, stored, places, told] of [
    ['38', 'Loss -.38', 0, false],
    ['38', 'Loss .38', 0, false],
    ['234', "Loss 1'234", 0, false],
    ['.38', 'Loss 10.38', 0, false],
    ['23.41', 'Loss 23.4\\271', 0, false],
    ['38', 'No.38', 1, false],
    ['38', 'Loss 38 dB', 1, false],
    ['23', 'Loss -23', 1, true],
    ['23', 'Loss < 23', 1, true],
    ['23', 'At 12:23', 1, true],
    ['234', 'Loss 1 234', 1, true],
    // A sign or a point at the start of the search.
    ['-45 V', 'From 23-45 V', 0, false],
    ['-45 V', 'From 23 - 45 V', 0, false],
    ['.38 mg', 'Loss 12.38 mg', 0, false],
    ['.38', 'Loss ......38', 0, false],
    ['-7', 'Error 4e-7', 0, false],
    ['-05', 'On 2024-05-12', 0, false],
    ['-19', 'COVID-19', 0, false],
    ['-45 V', 'At -45 V', 1, false],
    ['-45 V', 'At - 45 V', 1, false],
    ['.38 mg', 'Loss .38 mg', 1, false],
    // What follows a number.
    ['5 m', 'Width 5 mm', 0, false],
    ['5 m', 'Width 5 m\\262', 0, false],
    ['5 m', 'Speed 5 m/s', 1, true],
    ['5 mg', 'Dose 5 mg/L', 1, true],
    ['5 m', 'Width 5 m', 1, false],
    ['5', 'Sum $5M', 1, true],
    ['5', 'Sum $5', 1, false],
    ['5', 'Width 5 1/2 in', 1, true],
    ['5', 'Width 5 \\275 in', 1, true],
    ['23', 'From 23...45', 1, true],
    ['45', 'From 23...45', 1, true],
    ['23', 'From 23~45', 1, true],
    ['23', 'From 23 - 45', 1, true],
    ['345', 'Part 12_345', 1, true],
    ['23', 'See page 23...', 1, false],
    ['1.2', 'Rate 1.2e3', 0, false],
    ['4', 'Rate 4e-7', 0, false],
    ['1.2', 'Rate 1.2 \\327 10\\263', 1, true],
    ['1.2', 'Rate 1.2 E+03', 1, true],
    ['1,234', 'Profit \\(1,234\\)', 1, true],
    ['66', 'Profit -$66', 1, true],
    ['$66', 'Profit -$66', 1, true],
    ['55', 'Profit $\\(55\\)', 1, true],
    ['$66', 'Profit $66', 1, false],
    ['23.4', 'Loss \\(23.4\\)', 1, true],
    ['23.4', 'Loss \\(23.4 dB\\)', 1, false],
    ['2024', 'Report \\(2024\\)', 1, false],
    ['234 567', 'Sum 1 234 567', 1, true],
    // Another case can be another unit.
    ['5 mW', 'Power 5 MW', 1, true],
    ['5 mW', 'Power 5 mW', 1, false],
    ['5 Pa', 'Current 5 pA', 1, true],
    ['5 mhz', 'Clock 5 MHz', 1, false],
    ['5 ml', 'Dose 5 mL', 1, false],
  ] as const) {
    const pdf = await open(t, words(stored))
    const found = await pdf.find(find)
    assert.equal(found.places.length, places, `${find} in ${stored}`)
    assert.equal(/stands next to/u.test(found.notes.join()), told, `${find} in ${stored}`)
  }
})

test('notes tell about replaced fonts and pages without words', async (t) => {
  const pdf = await open(t, words('Hello'))
  const { notes } = await pdf.toImage(1)
  assert.match(
    notes.join(),
    /^Font Helvetica replaced\. 5 in x \d+, y \d+, width \d+, height \d+\.$/,
  )
  const scan = await open(t, onePicture())
  const { places, notes: scanned } = await scan.find('Hello')
  assert.deepEqual(places, [])
  assert.deepEqual(scanned, ['Page 1: No text in this area. A scan needs OCR from another tool.'])
})

test('pdfToImages draws the chosen pages one by one', async () => {
  const seen = []
  for await (const { page, width, height } of pdfToImages(path, { width: 120 }))
    seen.push([page, width, height])
  assert.deepEqual(seen, [
    [1, 120, 156],
    [2, 120, 156],
  ])
  const only = []
  for await (const { page, mimeType } of pdfToImages(path, {
    pages: [2],
    format: 'jpeg',
    scale: 0.1,
  }))
    only.push([page, mimeType])
  assert.deepEqual(only, [[2, 'image/jpeg']])
})

test('bytes, a Blob, a File and a URL give the same picture', async (t) => {
  const bytes = await readFile(path)
  const server = createServer(({ headers, url }, response) => {
    const [, from, to] = /bytes=(\d+)-(\d+)/u.exec(headers.range ?? '') ?? []
    if (url === '/whole.pdf') response.end(bytes)
    else {
      const part = bytes.subarray(Number(from), Number(to) + 1)
      response.writeHead(206, {
        'content-range': `bytes ${from}-${Number(from) + part.length - 1}/${bytes.length}`,
        'content-length': part.length,
      })
      response.end(part)
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const address = server.address()
  assert(address && typeof address === 'object')
  const url = new URL(`http://127.0.0.1:${address.port}/sample.pdf`)
  const { bytes: expected } = await (await open(t, path)).toImage(1, { width: 80 })
  for (const input of [bytes, new Blob([bytes]), new File([bytes], 'a.pdf'), url]) {
    const image = await (await open(t, input)).toImage(1, { width: 80 })
    same(image.bytes, expected)
  }
  await assert.rejects(openPdf(new URL('/whole.pdf', url)), /byte ranges\. Download the file first/)
  await assert.rejects(
    openPdf(new URL('file:///report.pdf')),
    /pass a File, or its path in Node\.js/,
  )
})

test('errors say what to do', async (t) => {
  const pdf = await open(t, path)
  for (const page of [0, 3, 1.5])
    await assert.rejects(pdf.toImage(page), {
      code: 'INVALID_INPUT',
      message: /Use a number from 1 to 2/,
    })
  await assert.rejects(pdf.toImage(1, unknown({ dpi: 300 })), /Set "scale" to dpi \/ 72/)
  await assert.rejects(pdf.toImage(1, unknown({ window: 1 })), /"window"/)
  await assert.rejects(
    openPdf('/nowhere/report.pdf'),
    /There is no file at "\/nowhere\/report\.pdf"/,
  )
  await assert.rejects(openPdf(psd), {
    code: 'UNSUPPORTED_FORMAT',
    message: 'This file is PSD and not PDF. Use openPsd from @purejsimage/psd.',
  })
  const picture = (await pdf.toImage(1, { scale: 0.1 })).bytes
  await assert.rejects(
    openPdf(picture),
    /This file is PNG and not PDF\. Use convert from purejsimage\./,
  )
  await assert.rejects(
    openPdf(new TextEncoder().encode('{"error": 1}')),
    /This file is not PDF\. .+JSON/,
  )
  await assert.rejects(openPdf(new TextEncoder().encode('%PDF-1.7\nnothing')), {
    code: 'INVALID_INPUT',
    message: /Invalid PDF structure/,
  })
  // A page with a damaged stream fails or tells about it.
  const broken = await open(
    t,
    objects([
      '<</Type/Catalog/Pages 2 0 R>>',
      '<</Type/Pages/Count 1/Kids[3 0 R]/MediaBox[0 0 9 9]>>',
      '<</Type/Page/Parent 2 0 R/Contents 4 0 R/Resources<</XObject<</X 5 0 R>>>>>>',
      streamObject('/Filter/FlateDecode', 'damaged'),
      gray('\0\xff'),
    ]),
  )
  await assert.rejects(broken.toImage(1), { name: 'ImageError' })
})

test('a signal and close() end the work', async (t) => {
  const reason = new Error('Enough')
  await assert.rejects(openPdf(path, { signal: AbortSignal.abort(reason) }), reason)
  const pdf = await open(t, path)
  await assert.rejects(pdf.toImage(1, { signal: AbortSignal.abort(reason) }), reason)
  await assert.rejects(pdf.find('test', { signal: AbortSignal.abort(reason) }), reason)
  const opening = new AbortController()
  const other = await open(t, path, { signal: opening.signal })
  const running = other.toImage(1, { width: 1200 })
  opening.abort(reason)
  await assert.rejects(running, reason)
  const drawing = pdf.toImage(1, { width: 1200 })
  pdf.close()
  pdf.close()
  await assert.rejects(drawing, /This PDF is closed\. Open it again/)
  await assert.rejects(pdf.toImage(1), /This PDF is closed\. Open it again/)
  await assert.rejects(pdf.text(1), /This PDF is closed/)
})
