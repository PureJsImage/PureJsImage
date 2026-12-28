import { deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { cite as portable } from '../src/cite/index.ts'
import { type CiteOptions, cite, openCitation } from '../src/cite/node.ts'
import { asianSheet, drawn, line, sheet } from './helpers/cite.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'

const warning = 'A line runs through it, so it can be crossed out.'
const size = '800 120'
const find = '1234'
const text = (word = find, x = 100, y = 60, pt = 10) =>
  `BT /F ${pt} Tf ${x} ${y} Td (${word}) Tj ET`
const page = (code: string, attrs = '') => sheet([], code, attrs, size)

async function crossed(file: Uint8Array, options: CiteOptions = { find }) {
  const answer = await cite(file, { maxTokens: 32, ...options })
  expect(answer.found, answer.reason).toBe('unclear')
  expect(answer.reason).toContain(warning)
  const [saved] = answer.citations
  expect(saved?.notes.join(' ')).toContain(warning)
  expect(saved?.value).toBeUndefined()
  return answer
}

for (const angle of [0, 2, 5, 10, 15, 25, 35, 45]) {
  for (const sign of angle ? [-1, 1] : [1]) {
    const rise = sign * 14 * Math.tan((angle * Math.PI) / 180)
    it(`warns at ${angle * sign} degrees`, async () => {
      await crossed(page(`${text()} .3 w ${line(97, 63 - rise, 125, 63 + rise)}`))
    })
  }
}

it.each([
  ['double', '97 62 m 125 62 l 97 65 m 125 65 l S'],
  ['X', '1 0 0 RG 97 58 m 125 68 l 97 68 m 125 58 l S'],
  ['zigzag', '0 0 1 RG 97 62 m 104 65 l 111 61 l 118 65 l 125 62 l S'],
  ['curve', '.5 G 97 63 m 105 56 118 70 125 63 c S'],
  ['rectangle', '98 62.5 26 1 re f'],
  ['thick', '3 w 98 63 m 125 63 l S'],
])('warns about a %s', async (_, code) => {
  await crossed(page(`${text()} ${code}`))
})

// Browsers and word processors draw a line that ends with the letters. Helvetica digits are 0.556 wide.
it.each([
  ['1234', 100.4, 12, '100.4 63.1 26.7 .7 re f'],
  ['4', 100, 10, '100 62.9 5.56 .7 re f'],
  ['7', 100, 10, `.6 w ${line(100, 63.2, 105.56, 63.2)}`],
] as const)('warns about a line exactly as long as %s', async (word, x, pt, code) => {
  await crossed(page(`${text(word, x, 60, pt)} ${code}`), { find: word })
})

it.each([
  ['the bar of a 4', '4', ''],
  ['a line below', '4', '100 58.9 5.56 .7 re f'],
  ['a border above', '1234', '60 69.5 200 .7 re f'],
  [
    'strips of a background',
    '1234',
    Array.from({ length: 24 }, (_, i) => `.${80 - i} g 90 ${54 + i} 60 1 re f`).join(' '),
  ],
])('does not take %s for a line through it', async (_, word, code) => {
  expect((await cite(page(`${code} 0 g ${text(word)}`), { find: word })).found).toBe('yes')
})

it.each([
  'StrikeOut/QuadPoints[98 68 125 68 98 58 125 58]',
  'Ink/InkList[[98 61 108 65 125 62]]',
  'Line/L[98 60 125 66]',
])('checks a visible annotation %s', async (spec) => {
  const attrs = `/Annots[<</Type/Annot/Subtype/${spec}/Rect[96 56 127 70]/C[1 0 0]>>]`
  await crossed(page(text(), attrs))
  expect((await cite(page(text(), attrs.replace('/Rect', '/F 2/Rect')), { find })).found).toBe(
    'yes',
  )
})

it.each([
  ['7', 5, '0.8 g', '105'],
  ['123456789012', 14, '0.6 0.8 1 rg', '197'],
  ['42 W', 10, '1 g', '129'],
  ['three old words', 10, '1 g', '180'],
] as const)('checks %s on a shaded row', async (word, pt, shade, end) => {
  await crossed(
    page(
      `${shade} 90 48 150 32 re f 0 g ${text(word, 100, 60, pt)} 97 ${60 + pt * 0.3} m ${end} ${60 + pt * 0.3} l S`,
    ),
    { find: word },
  )
})

it('checks a steep slash through a long number and a page crossed corner to corner', async () => {
  const number = '123456789012'
  await crossed(page(`${text(number)} 97 27 m 169 99 l S`), { find: number })
  await crossed(page(`${text()} 0 0 m 800 120 l S`))
})

it('checks turned words and both lines of a paragraph', async () => {
  await crossed(page(`q 0 1 -1 0 170 -60 cm ${text()} 98 63 m 125 63 l S Q`))
  const file = page(`${text()} ${text('5678', 100, 45)} 95 72 m 127 39 l S`)
  for (const word of [find, '5678']) await crossed(file, { find: word })
})

const table = (value: string, mark: string) => {
  const { words, lines } = drawn([20, 100, 210, 310], 100, [
    ['Name', 'Load', 'Speed'],
    ['Fan', value, '5432'],
    ['Pump', '7654', '3210'],
  ])
  return sheet(words, `${lines} ${mark}`, '', size)
}
const names = { row: 'Fan', heading: 'Load' }
it('names the one crossed word of a cell', async () => {
  const file = table('first old last', '124 69 m 138 69 l S')
  const result = await crossed(file, names)
  expect(result.reason).toContain('"old"')
})
it('checks the whole row and the area of a table cancelled corner to corner', async () => {
  const row = table(find, '20 69 m 310 69 l S')
  for (const word of ['Fan', find, '5432']) await crossed(row, { find: word })
  expect((await cite(row, { find: '7654' })).found).toBe('yes')
  const all = table(find, '20 100 m 310 40 l S')
  for (const word of [find, '5432', '7654', '3210']) await crossed(all, { find: word })
})
it('checks a search, its region and the file on reopening even without the saved warning', async () => {
  const file = table(find, '103 65 m 131 73 l S')
  const answer = await crossed(file, { find, near: 'Fan' })
  const region = answer.citations[0]?.regions[0]
  if (!region) throw Error('Missing place')
  for (const options of [names, { find }, { region }]) {
    const [saved] = (await crossed(file, options)).citations
    if (!saved) throw Error('Missing citation')
    const again = await openCitation({ ...saved, notes: [] }, { file, maxTokens: 32 })
    expect(again.same).toBe('unclear')
    expect(again.reason).toContain(warning)
  }
  expect((await portable(file, { find })).reason).toContain(warning)
})
it.each([
  [137, 60],
  [100, 77],
])('shows the other value at %i, %i', async (x, y) => {
  const file = page(`${text()} ${text('5678', x, y)} 97 63 m 125 63 l S`)
  const answer = await crossed(file)
  const scale = (answer.citations[0]?.size.width ?? 0) / 800
  expect(answer.picture?.fromFile((x + 20) * scale, (120 - y - 4) * scale)).toBeDefined()
  expect((await cite(file, { find: '5678' })).found).toBe('yes')
})

it.each([
  ['underline', '98 59 m 125 59 l S'],
  ['overline', '98 68 m 125 68 l S'],
  ['box', '100 60 22 8 re S'],
  ['table', '80 60 m 160 60 l 100 45 m 100 85 l S'],
  ['first letter', '75 63 m 104 63 l S'],
  ['chart', '75 45 m 115 57 l 155 51 l S'],
  ['watermark', '.88 G 3 w 60 55 m 150 71 l S'],
  ['white type on dark paper', '0 g 85 40 70 40 re f 1 g'],
  ['highlight', '1 1 0 rg 95 59 35 10 re f 0 g'],
  ['checkbox', '86 59 9 9 re S 87 64 m 90 61 l 94 66 l S'],
  ['fraction', `${text('55', 105, 48)} 99 58 m 124 58 l S`],
])('leaves a %s alone', async (_, mark) => {
  const result = await cite(page(`${mark} ${text()}`), { find, maxTokens: 16 })
  expect(result.citations[0]?.regions[0]?.text).toBe(find)
  expect(result.citations[0]?.notes.join(' ')).not.toContain(warning)
  expect(result.reason).not.toContain(warning)
})

it('leaves a bar touching a digit above a fraction alone', async () => {
  const file = page(`${text('2')} ${text('1', 100, 49)} 1.5 w 94 60 m 112 60 l S`)
  const result = await cite(file, { find: '2', maxTokens: 16 })
  expect(result.citations[0]?.regions[0]?.text).toBe('2')
  expect(result.reason).not.toContain(warning)
})

it('leaves type and punctuation alone', async () => {
  const file = page(
    `${text('7 Z E = - ~ % / # \\330 t 12/05/2026 ........ \\227\\227\\227')} BT /F 8 Tf -1 Tc 100 30 Td (SMALL) Tj ET`,
  )
  for (const bytes of [
    file,
    asianSheet(
      [['CJK 中文 日本語', 100, 60]],
      '0.4 w 116 60 6 7 re S 119 59 m 119 68 l S 125 60 6 7 re S 125 63 m 131 63 l S',
    ),
    ...['Helvetica-Bold', 'Helvetica-Oblique', 'Symbol'].map((font) =>
      pageFile(
        text('ZEta'),
        `/Font<</F<</Type/Font/Subtype/Type1/BaseFont/${font}>>>>`,
        [],
        '',
        '',
        size,
      ),
    ),
  ]) {
    const result = await cite(bytes, { page: 1, maxTokens: 32 })
    expect(result.citations[0]?.regions[0]?.text).toBeTruthy()
    expect(result.found, result.reason).toBe('yes')
  }
})

// A bitmap of four nines with a separate, optional pen stroke.
function scan(mark: boolean, stored: boolean) {
  const pixels = new Uint8Array(400 * 60).fill(255)
  for (let x = 0; x < 400; x++) {
    const i = (x - 100) % 11
    for (let y = 0; y < 60; y++) {
      const digit =
        x >= 100 &&
        x < 144 &&
        i >= 1 &&
        i <= 9 &&
        y >= 15 &&
        y < 30 &&
        (y === 15 || y === 22 || i === 9 || (i === 1 && y <= 22))
      const pen = mark && x >= 96 && x <= 148 && Math.abs(y - 22 - (x - 122) * 0.2) < 1
      if (digit || pen) pixels[y * 400 + x] = 0
    }
  }
  return pageFile(
    `q 400 0 0 60 0 0 cm /X Do Q ${stored ? 'BT /F 20 Tf 3 Tr 100 30 Td (9999) Tj ET' : ''}`,
    '/Font<</F<</Subtype/Type1/BaseFont/Helvetica>>>>/XObject<</X 5 0 R>>',
    [
      streamObject(
        '/Type/XObject/Subtype/Image/Width 400/Height 60/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/FlateDecode',
        deflateSync(pixels).toString('latin1'),
      ),
    ],
    '',
    '',
    '400 60',
  )
}
it.each([true, false])('checks a scan with stored words set to %s', async (stored) => {
  const options: CiteOptions = {
    find: '9999',
    ...(!stored
      ? {
          words: async ({ width }) => {
            const s = width / 400
            return {
              by: 'Test',
              words: [
                {
                  text: '9999',
                  x: 100 * s,
                  y: 15 * s,
                  width: 44 * s,
                  height: 15 * s,
                  confidence: 1,
                },
              ],
            }
          },
        }
      : {}),
  }
  await crossed(scan(true, stored), options)
  const clean = await cite(scan(false, stored), options)
  expect(clean.citations[0]?.regions[0]?.text).toBe('9999')
  expect(clean.reason).not.toContain(warning)
})
it('checks a picture over the letters and leaves a pattern behind them alone', async () => {
  const image =
    '/Type/XObject/Subtype/Image/Width 8/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray'
  const make = (code: string, data: string) =>
    pageFile(
      code,
      '/Font<</F<</Subtype/Type1/BaseFont/Helvetica>>>>/XObject<</X 5 0 R>>',
      [streamObject(image, data)],
      '',
      '',
      size,
    )
  await crossed(make(`${text()} 29 0 0 1 97 63 cm /X Do`, '\0'.repeat(8)))
  const clean = make(`q 40 0 0 20 90 50 cm /X Do Q ${text()}`, '\xee\xbb'.repeat(4))
  expect((await cite(clean, { find })).found).toBe('yes')
})

it('leaves a value alone when a chart line across the page misses it', async () => {
  const answer = await cite(table(find, '0 0 m 800 120 l S'), names)
  expect(answer.found).toBe('yes')
})
