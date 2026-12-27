import { deflateSync } from 'node:zlib'
import { objects, streamObject } from './pdf.ts'
import { pageFile } from './pdf-page.ts'

const fonts = '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>>>'
/** Words at places in points from the lower left corner. */
export type Written = readonly [text: string, x: number, y: number, size?: number]

const codeOf = (words: readonly Written[], more: string) =>
  `${more} BT ${words
    .map(([text, x, y, size = 10]) => `/F ${size} Tf 1 0 0 1 ${x} ${y} Tm (${text}) Tj`)
    .join(' ')} ET`

/** One page with some words, of 612 by 792 points if no other size is given. */
export const sheet = (words: readonly Written[], more = '', attrs = '', size = '612 792') =>
  pageFile(codeOf(words, more), fonts, [], attrs, '', size)

/** Several pages with words and lines. */
export const sheets = (
  pages: readonly { readonly words: readonly Written[]; readonly lines: string }[],
  size = '612 792',
) =>
  objects([
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + 2 * i} 0 R`).join(' ')}]/MediaBox[0 0 ${size}]/Resources<<${fonts}>>>>`,
    ...pages.flatMap(({ words, lines }, i) => [
      `<</Type/Page/Parent 2 0 R/Contents ${4 + 2 * i} 0 R>>`,
      streamObject('', codeOf(words, lines)),
    ]),
  ])

/** Rows of 18 points without lines around their cells. An empty text gives an empty cell. */
export const rowsOfWords = (
  x: readonly number[],
  top: number,
  cells: readonly (readonly string[])[],
) =>
  cells.flatMap((row, i) =>
    row.flatMap((text, j): Written[] => (text ? [[text, x[j] ?? 0, top - 18 * i]] : [])),
  )

export const line = (x: number, y: number, right: number, top: number) =>
  `${x} ${y} m ${right} ${top} l S`
/**
 * Cells with lines around them. An empty text gives an empty cell. `open` has the row and the column
 * of each cell that goes on in the next row.
 */
export function drawn(
  x: readonly number[],
  top: number,
  cells: readonly (readonly string[])[],
  open: readonly (readonly [row: number, column: number])[] = [],
) {
  const bottom = top - 20 * cells.length
  const sides = x.slice(0, -1).map((left, column) => [left, x[column + 1] ?? left] as const)
  return {
    words: cells.flatMap((row, i) =>
      row.flatMap((text, j): Written[] =>
        text ? [[text, (x[j] ?? 0) + 6, top - 14 - 20 * i]] : [],
      ),
    ),
    lines: [
      ...[...cells, []].flatMap((_, i) =>
        sides.flatMap(([left, right], j) =>
          open.some(([row, column]) => row === i - 1 && column === j)
            ? []
            : [line(left, top - 20 * i, right, top - 20 * i)],
        ),
      ),
      ...x.map((at) => line(at, bottom, at, top)),
    ].join(' '),
  }
}

/** A page whose background is a gray picture of 24 million pixels, with one small line of text. */
export function sheetOnPicture(text: string) {
  const size = { width: 4200, height: 5800 }
  const bytes = deflateSync(new Uint8Array(size.width * size.height).fill(200), { level: 1 })
  return pageFile(
    `q 612 0 0 792 0 0 cm /X Do Q BT /F 5 Tf 1 0 0 1 72 700 Tm (${text}) Tj ET`,
    `${fonts}/XObject<</X 5 0 R>>`,
    [
      streamObject(
        `/Type/XObject/Subtype/Image/Width ${size.width}/Height ${size.height}/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/FlateDecode`,
        bytes.toString('latin1'),
      ),
    ],
    '',
    '',
    '612 792',
  )
}

/** The same with letters that the font does not have. The file names them in a table of its own. */
export function asianSheet(words: readonly Written[], more = '') {
  const letters = [...new Set(words.flatMap(([text]) => [...text]))].filter((one) => one > '\u2fff')
  const codeOf = (letter: string) => letters.indexOf(letter) + 0xa1
  const hex = (value: number, digits: number) => value.toString(16).padStart(digits, '0')
  const names = letters.map(
    (letter) => `<${hex(codeOf(letter), 2)}> <${hex(letter.charCodeAt(0), 4)}>`,
  )
  const map = `1 begincodespacerange <00> <ff> endcodespacerange ${names.length} beginbfchar ${names.join('\n')} endbfchar`
  const codes = (text: string) =>
    [...text].map((one) => (one > '\u2fff' ? `\\${codeOf(one).toString(8)}` : one)).join('')
  return pageFile(
    `${more} BT ${words
      .map(([text, x, y, size = 10]) => `/F ${size} Tf 1 0 0 1 ${x} ${y} Tm (${codes(text)}) Tj`)
      .join(' ')} ET`,
    fonts.replace('/WinAnsiEncoding', '/WinAnsiEncoding/ToUnicode 5 0 R'),
    [streamObject('', map)],
    '',
    '',
    '612 792',
  )
}
