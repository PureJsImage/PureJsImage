import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { pageFile } from '../tests/helpers/pdf-page.ts'

declare const pageReader: typeof import('../src/pdf-pages/index.ts')
test.beforeEach(async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/pdf-pages/index.ts'],
    platform: 'browser',
    format: 'iife',
    globalName: 'pageReader',
    bundle: true,
    write: false,
  })
  await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? '' })
})

test('finds a word in a scan text layer and draws that region from a Blob', async ({ page }) => {
  const input = pageFile(
    '10 78 12 10 re f BT /F 10 Tf 3 Tr 10 80 Td (Hi there) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
  )
  const result = await page.evaluate(
    async (bytes) => {
      const doc = await pageReader.openPdfPages(new Blob([Uint8Array.from(bytes)]))
      const { lines, notes } = await doc.text(1, { width: 200 })
      const word = lines.flat().find((w) => w[0] === 'Hi')
      if (!word) throw Error('Missing scan text')
      const [, x, y, width, height] = word
      const { dataset } = await doc.draw(1, { width: 200, region: { x, y, width, height } })
      doc.close()
      let black = 0
      for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
        for (const sample of band.data) if (!sample) black++
        band.release?.()
      }
      return { word, black, notes }
    },
    [...input],
  )
  expect(result).toEqual({
    word: ['Hi', 20, 24, 24, 20],
    black: 24 * 20 * 3,
    notes: [expect.stringContaining('OCR')],
  })
})

test('reads just the selected amount in an ActualText span', async ({ page }) => {
  const input = pageFile(
    'BT /F 10 Tf 10 50 Td /Span <</ActualText(100 200)>> BDC (100 200) Tj EMC ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
  )
  const result = await page.evaluate(
    async (bytes) => {
      const doc = await pageReader.openPdfPages(new File([Uint8Array.from(bytes)], 'prices.pdf'))
      const region = { x: 34, y: 40, width: 18, height: 20 }
      const [text, drawing] = await Promise.all([doc.text(1, { region }), doc.draw(1, { region })])
      doc.close()
      for await (const band of drawing.dataset.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
      })) {
        if (!band.data.some((value) => value < 128)) throw Error('Missing amount')
        band.release?.()
      }
      return { lines: text.lines, notes: drawing.notes }
    },
    [...input],
  )
  expect(result.lines).toEqual([[['200', 0, 2, 18, 10]]])
  expect(result.notes).toHaveLength(1)
  expect(result.notes[0]?.box.x).toBeLessThan(2)
  expect(result.notes[0]?.box.y).toBeLessThan(5)
})

test('keeps amounts together and citations separate in a table', async ({ page }) => {
  const input = pageFile(
    'BT /F 6 Tf 2 70 Td [(+1A234,5) -165 (%)] TJ 55 0 Td (10) Tj /F 4 Tf 7.2 2 Td (2) Tj ET',
    '/Font<</F<</BaseFont/Courier/Encoding<</Differences[65 /uni2009]>>>>>>',
  )
  const result = await page.evaluate(
    async (bytes) => {
      const doc = await pageReader.openPdfPages(Uint8Array.from(bytes))
      const { lines, notes } = await doc.text(1)
      doc.close()
      return { rows: lines.map((row) => row.map((w) => w[0])), notes }
    },
    [...input],
  )
  expect(result.rows).toEqual([['+1234,5%', '10', '2']])
  expect(result.notes.join()).toContain('raised')
})

test('keeps every digit of a compressed amount', async ({ page }) => {
  const input = pageFile(
    'BT /F 10 Tf 10 Tz 10 80 Td (11000.00) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
  )
  const words = await page.evaluate(
    async (bytes) => {
      const doc = await pageReader.openPdfPages(Uint8Array.from(bytes))
      const { lines } = await doc.text(1)
      doc.close()
      return lines.flat().map(([text]) => text)
    },
    [...input],
  )
  expect(words).toEqual(['11000.00'])
})

test('reads browser files in order and identifies invisible words', async ({ page }) => {
  const pdf = pageFile(
    'BT /F 10 Tf 3 Tr 10 80 Td (Label) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
  )
  const rows = await page.evaluate(
    async (bytes) => {
      const file = new File([Uint8Array.from(bytes)], 'label.pdf')
      const rows = []
      for await (const p of pageReader.readText([file, new File([], 'bad.pdf'), file]))
        rows.push('error' in p ? 'error' : p.doubts[0]?.kind)
      return rows
    },
    [...pdf],
  )
  expect(rows).toEqual(['hidden', 'error', 'hidden'])
})

test('distinguishes the replacement from the number below it', async ({ page }) => {
  const input = pageFile(
    'BT /F 10 Tf 10 80 Td (12) Tj ET 1 g 8 76 20 16 re f 0 g BT /F 10 Tf 10 80 Td (35) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
  )
  const hidden = await page.evaluate(
    async (bytes) => {
      for await (const result of pageReader.readText([
        new File([Uint8Array.from(bytes)], 'patch.pdf'),
      ])) {
        if ('error' in result) throw Error(result.error)
        return result.doubts.map((d) => result.lines[d.line]?.[d.word]?.[0])
      }
    },
    [...input],
  )
  expect(hidden).toEqual(['12'])
})
