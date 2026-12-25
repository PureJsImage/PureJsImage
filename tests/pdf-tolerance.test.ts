import { expect, it } from 'vitest'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { objects, streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { drawn } from './helpers/pdf-read.ts'

// Each file breaks a rule of the format in a way that other PDF programs accept.
const incomplete = 'Incomplete PDF content. Check the page.'
const damaged = 'Damaged data. The part after the damage is missing or wrong.'
const picture = '/Type/XObject/Subtype/Image/Width 2/Height 2/BitsPerComponent 8'
const place = '100 0 0 100 0 0 cm /X Do'

it('draws both sides of a wrong command, of a stray sign and of an extra Q', async () => {
  for (const wrong of ['0 cm', ')', 'Q', '/Missing gs']) {
    const page = await drawn(
      pageFile(`1 0 0 rg 0 0 40 100 re f ${wrong} 0 0 1 rg 60 0 40 100 re f`),
    )
    expect(page.at(20, 50), wrong).toBe(0xff0000)
    expect(page.at(80, 50), wrong).toBe(0x0000ff)
    expect(
      page.notes.map((note) => note.kind),
      wrong,
    ).toEqual([incomplete])
  }
})

it('passes over an entry of the page contents that is no stream', async () => {
  const file = objects([
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Count 1/Kids[3 0 R]/MediaBox[0 0 100 100]>>',
    '<</Type/Page/Parent 2 0 R/Contents[4 0 R 5 0 R]>>',
    '<</Type/Nothing>>',
    streamObject('', '0 1 0 rg 0 0 100 100 re f'),
  ])
  const page = await drawn(file)
  expect(page.at(50, 50)).toBe(0x00ff00)
  expect(page.notes.map((note) => note.kind)).toEqual([incomplete])
})

it('does not mix a transparent line with the fill of the same command', async () => {
  const page = await drawn(
    pageFile('/A gs 1 0 0 rg 0 0 1 RG 20 w 30 30 40 40 re B', '/ExtGState<</A<</ca .5/CA .5>>>>'),
  )
  expect(page.at(50, 50)).toBe(0xff7f7f)
  // The line covers 10 points inside the edge, and 10 points outside of it.
  expect(page.at(35, 50)).toBe(0x7f7fff)
  expect(page.at(25, 50)).toBe(0x7f7fff)
  expect(page.notes).toEqual([])
})

it('keeps the words with a font when other words have none', async () => {
  const document = await openPdfPages(
    pageFile(
      'BT (Lost) Tj /A 12 Tf 10 50 Td (Kept) Tj ET',
      '/Font<</A<</Subtype/Type1/BaseFont/Helvetica>>>>',
    ),
  )
  const { lines } = await document.text(1)
  const text = lines.flat().map((word) => word[0])
  expect(text).toEqual(['Kept'])
  document.close()
})

it('draws the rows of a picture whose data ends early', async () => {
  const page = await drawn(
    pageFile(place, '/XObject<</X 5 0 R>>', [
      streamObject(`${picture}/ColorSpace/DeviceGray`, '\0\0'),
    ]),
  )
  expect(page.at(50, 20)).toBe(0x000000)
  expect(page.at(50, 80)).toBe(0xffffff)
  expect(page.notes.map((note) => note.kind)).toEqual([damaged])
})

it('draws a gray picture that carries an RGB profile', async () => {
  const profile = Buffer.alloc(200)
  profile.writeUInt32BE(200, 0)
  profile.write('mntrRGB XYZ ', 12)
  profile.write('acsp', 36)
  const page = await drawn(
    pageFile(place, '/XObject<</X 5 0 R>>', [
      streamObject(`${picture}/ColorSpace[/ICCBased 6 0 R]`, '\0\0\x80\x80'),
      streamObject('/N 1', profile.toString('latin1')),
    ]),
  )
  expect(page.at(50, 20)).toBe(0x000000)
  expect(page.at(50, 80)).toBe(0x808080)
  expect(page.notes).toEqual([])
})

it('opens a page that is listed twice, has no size, or follows a comment', async () => {
  const file = (kids: string, box = '/MediaBox[0 0 100 100]', contents = '4 0 R') =>
    objects([
      '<</Type/Catalog/Pages 2 0 R>>',
      `<</Type/Pages/Count 2/Kids[${kids}]${box}>>`,
      `<</Type/Page/Parent 2 0 R/Contents ${contents}>>`,
      streamObject('', '0 0 1 rg 0 0 1000 1000 re f'),
    ])
  const twice = await openPdfPages(file('3 0 R 3 0 R'))
  expect(twice.pages).toHaveLength(2)
  twice.close()
  const letter = await drawn(file('3 0 R', ''))
  expect([letter.width, letter.data.length / 3 / letter.width]).toEqual([612, 792])
  const comment = await drawn(file('3 0 R', undefined, '4 0 R% the drawing\n'))
  expect(comment.at(50, 50)).toBe(0x0000ff)
  // A branch that holds itself has no end.
  await expect(openPdfPages(file('2 0 R'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
})

it('reads a table that starts at 1 but lists the free entry first', async () => {
  const text = pageFile('0 0 1 rg 0 0 100 100 re f').toString('latin1')
  const document = await openPdfPages(Buffer.from(text.replace('xref\n0 5', 'xref\n1 5'), 'latin1'))
  expect(document.pages).toHaveLength(1)
  expect((await drawn(document)).at(50, 50)).toBe(0x0000ff)
  document.close()
})

it('opens a file that protects only its attachments, and names other protection', async () => {
  const file = (security: string) =>
    objects(
      [
        '<</Type/Catalog/Pages 2 0 R>>',
        '<</Type/Pages/Count 1/Kids[3 0 R]/MediaBox[0 0 100 100]>>',
        '<</Type/Page/Parent 2 0 R/Contents 4 0 R>>',
        streamObject('', '0 0 1 rg 0 0 100 100 re f'),
        `<<${security}>>`,
      ],
      '/Encrypt 5 0 R/ID[<00><00>]',
    )
  const key = `<${'00'.repeat(32)}>`
  const page = await drawn(
    file(
      `/Filter/Standard/V 4/R 4/Length 128/P -4/O${key}/U${key}/StmF/Identity/StrF/Identity/EFF/StdCF/CF<</StdCF<</CFM/AESV2/Length 16>>>>`,
    ),
  )
  expect(page.at(50, 50)).toBe(0x0000ff)
  await expect(openPdfPages(file('/Filter/Adobe.PubSec/V 4'))).rejects.toThrow(
    'Open this protected file in a PDF program.',
  )
})
