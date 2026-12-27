import { deflateSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { cite, readTables } from '../src/cite/index.ts'
import { collect } from '../src/collect/index.ts'
import { runCommand } from '../src/command/index.ts'
import { openPdfPages, readText, type TextPage } from '../src/pdf-pages/index.ts'
import { sheet } from './helpers/cite.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { readerOf, scanOf } from './helpers/scan.ts'

const report = sheet(
  [
    ['Test report 118', 72, 170],
    ['Output power at full load 45.2 W', 72, 140],
    ['Limit 30 W', 72, 120],
    ['Result FAIL', 72, 100],
    ['The unit was returned to the maker.', 72, 80],
  ],
  '',
  '',
  '300 210',
)
const stamp = '0 Tr /F 9 Tf 1 0 0 1 72 195 Tm (Case 23-0114 Document 7) Tj'
/** The words of the stamp and of the report, as a program sees them in the picture. */
const seen = sheet(
  [
    ['Case 23-0114 Document 7', 72, 195, 9],
    ['Test report 118', 72, 170],
    ['Output power at full load 45.2 W', 72, 140],
    ['Limit 30 W', 72, 120],
    ['Result FAIL', 72, 100],
    ['The unit was returned to the maker.', 72, 80],
  ],
  '',
  '',
  '300 210',
)
let scan: Uint8Array
beforeAll(async () => {
  scan = await scanOf(report, stamp)
})

const pagesOf = async (input: Uint8Array, more = {}) => {
  const pages: TextPage[] = []
  for await (const page of readText([{ name: 'a.pdf', input }], more)) {
    if ('error' in page) throw Error(page.error)
    pages.push(page)
  }
  return pages
}
const rowsOf = ({ lines }: Pick<TextPage, 'lines'>) =>
  lines.map((line) => line.map(([text]) => text).join(' '))

/** A page of 300 x 210 points with a gray picture on all of it, and more on top. */
const onPicture = (gray: (x: number, y: number) => number, more: string) => {
  const [width, height] = [150, 105]
  const data = Uint8Array.from({ length: width * height }, (_, i) =>
    gray(i % width, Math.floor(i / width)),
  )
  const dict = `/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/FlateDecode`
  return pageFile(
    `q 300 0 0 210 0 0 cm /X Do Q ${more}`,
    '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>/XObject<</X 5 0 R>>',
    [
      `<<${dict}/Length ${deflateSync(data).length}>>stream\n${deflateSync(data).toString('latin1')}\nendstream`,
    ],
    '',
    '',
    '300 210',
  )
}

describe('a scan with one stored line', () => {
  it('says that the picture has more words', async () => {
    const [page] = await pagesOf(scan)
    expect(page && rowsOf(page)).toEqual(['Case 23-0114 Document 7'])
    expect(page).toMatchObject({ unreadPicture: true })
    expect(page?.notes[0]).toContain('Only the stored words are here.')
  })

  it('never says that something is not in the file', async () => {
    const found = await cite(scan, { find: 'FAIL' })
    expect(found).toMatchObject({ found: 'unclear', pagesNotRead: [1], pagesWithoutWords: [] })
    expect(found.reason).toContain('The picture on page 1 has words that are not stored.')
    expect(await cite(scan, { row: 'Limit' })).toMatchObject({
      found: 'unclear',
      pagesNotRead: [1],
    })
    expect(await readTables(scan)).toMatchObject({ tables: [], pagesNotRead: [1] })
    const job = { values: { result: { ask: [{ find: 'FAIL' }] } } }
    for await (const { lines } of collect([{ name: 'a.pdf', input: scan }], job)) {
      expect(lines).toMatchObject([{ state: 'unclear' }])
      expect(lines[0]?.notes[0]).toMatch(/words that are not stored\. Look at the picture\.$/u)
    }
    // A stored word is still found.
    expect(await cite(scan, { find: '23-0114' })).toMatchObject({ found: 'yes' })
  })

  it('reads the picture and keeps the stored line once', async () => {
    const [page] = await pagesOf(scan, { words: readerOf(seen) })
    expect(page && rowsOf(page)).toEqual([
      'Case 23-0114 Document 7',
      'Test report 118',
      'Output power at full load 45.2 W',
      'Limit 30 W',
      'Result FAIL',
      'The unit was returned to the maker.',
    ])
    expect(page).toMatchObject({ readBy: 'reader 1.0' })
    expect(page).not.toHaveProperty('unreadPicture')
    expect(page?.confidence?.[0]).toEqual([null, null, null, null])
    expect(page?.confidence?.[1]).toEqual([0.95, 0.95, 0.95])
    const found = await cite(scan, { find: 'FAIL', words: readerOf(seen) })
    expect(found).toMatchObject({ found: 'yes' })
    expect(found.citations[0]?.notes.join()).toContain('read these words from the picture')
    // The reader did not give these words.
    const own = await cite(scan, { find: '23-0114', words: readerOf(seen) })
    expect(own.citations[0]?.notes.join()).not.toContain('read these words from the picture')
  })

  it('tells about the picture before the words are read', async () => {
    const files = {
      stat: async (path: string) =>
        path === 'a.pdf' ? { bytes: scan.length, folder: false } : undefined,
      read: async () => scan,
      list: async () => [],
      write: async () => {},
    }
    const { stdout } = await runCommand(['inspect', 'a.pdf'], files)
    expect(stdout).toContain('A picture covers most of this page')
    const { stderr } = await runCommand(['text', 'a.pdf'], files)
    expect(stderr).toContain('a.pdf p. 1  Only the stored words are here.')
  })
})

describe('a page with stored text on a picture', () => {
  const code = 'BT /F 12 Tf 1 0 0 1 72 170 Tm (Balance 145) Tj ET'
  it.each([
    ['plain paper', () => 240],
    ['a photo', (x: number, y: number) => 120 + 100 * Math.sin(x / 9) * Math.cos(y / 7)],
    ['noise', (x: number, y: number) => (x * 7919 + y * 104729 + x * y * 31) % 256],
  ])('gives no note for %s', async (_, gray) => {
    const file = onPicture(gray, code)
    const [page] = await pagesOf(file)
    expect(page && rowsOf(page)).toEqual(['Balance 145'])
    expect(page).not.toHaveProperty('unreadPicture')
    expect(page?.notes.join()).not.toContain('picture')
    expect(await cite(file, { find: 'FAIL' })).toMatchObject({ found: 'no', pagesNotRead: [] })
  })

  it('does not ask for the words again when the scan has all of them', async () => {
    const stored =
      '0 Tr /F 12 Tf 1 0 0 1 72 170 Tm (Test report 118) Tj 1 0 0 1 72 140 Tm (Output power at full load 45.2 W) Tj 1 0 0 1 72 120 Tm (Limit 30 W) Tj 1 0 0 1 72 100 Tm (Result FAIL) Tj 1 0 0 1 72 80 Tm (The unit was returned to the maker.) Tj'
    let asked = 0
    const words = () => {
      asked++
      return { by: 'reader 1.0', words: [] }
    }
    const file = await scanOf(report, stored)
    expect(await cite(file, { find: 'PASS', words })).toMatchObject({ found: 'no' })
    expect(asked).toBe(0)
  })

  it('says in one call that a picture covers the page', async () => {
    const paper = await openPdfPages(scan)
    const { notes } = await paper.text(1)
    expect(notes.join()).toContain('A picture covers most of this page.')
    paper.close()
  })
})
