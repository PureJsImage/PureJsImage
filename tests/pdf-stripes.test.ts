import { expect, it } from 'vitest'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { pageFile } from './helpers/pdf-page.ts'

const font = '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>>>'
const [first, second] = ['August 15th, 2014', 'Agent Authorization']
/** Courier letters are 6 points wide at this size. An edge between two letters of one line cuts the other. */
const drawn = `BT /F 10 Tf 10 60 Td (${first}) Tj 3 -20 Td (${second}) Tj ET`
/** Draw the whole page once for each stripe between two edges. */
const stripes = (edges: readonly number[], code = drawn) =>
  edges
    .slice(1)
    .map((edge, i) => {
      const from = edges[i] ?? 0
      return `q ${from} 0 ${edge - from} 100 re W n ${code} Q`
    })
    .join(' ')

async function read(code: string) {
  const paper = await openPdfPages(pageFile(code, font, [], '', '', '400 100'))
  const { lines } = await paper.text(1)
  paper.close()
  return lines
}

it('reads a page that is drawn in stripes like the whole page', async () => {
  const whole = await read(drawn)
  expect(whole.map((line) => line.map(([word]) => word).join(' '))).toEqual([first, second])
  // In the middle of a letter, between two letters, right after the start and right before the end.
  for (const edge of [19, 22, 22.05, 27.95, 47, 50.02, 93, 99])
    expect(await read(stripes([0, edge, 400])), `${edge}`).toEqual(whole)
  expect(await read(stripes([0, 19, 25, 48.5, 70, 96.03, 400]))).toEqual(whole)
})

it('keeps words apart that only touch, and letters that stand twice in the text', async () => {
  const words = async (code: string) => (await read(code)).map((line) => line.map(([word]) => word))
  const at = (x: number, text: string) => `BT /F 10 Tf ${x} 60 Td (${text}) Tj ET`
  // Two cells without a clip.
  expect(await words(`${at(10, '120')} ${at(100, 'x')} ${at(28, '45')}`)).toEqual([
    ['120', '45', 'x'],
  ])
  expect(await words(stripes([0, 19, 400], at(10, 'book 2200 ooze')))).toEqual([
    ['book', '2200', 'ooze'],
  ])
})
