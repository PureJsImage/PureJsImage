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

it('reads the repeated letter of two strips without a clip once', async () => {
  const at = (x: number, text: string) => `BT /F 10 Tf ${x} 60 Td (${text}) Tj ET`
  const between = at(160, 'end')
  const full = await read(`${at(10, 'book')} ${at(70, '9912')} ${between}`)
  const split = await read(
    [at(10, 'boo'), at(70, '99'), between, at(22, 'ok'), at(76.03, '912')].join(' '),
  )
  expect(split).toEqual(full)
  // One shared letter alone cannot join two words with a different overlap.
  const apart = await read([at(10, 'ball'), between, at(30, 'lamp')].join(' '))
  expect(apart.flat().map(([word]) => word)).toEqual(['ball', 'lamp', 'end'])
  // A clip leaves only the lowest part of the second word.
  const rest = await read(`${at(10, 'boo')} ${between} q 0 57 400 2 re W n ${at(22, 'ok')} Q`)
  expect(rest.flat()[0]?.[0]).toBe('boo')
})

it('keeps a whole word once when a second impression is offset by a point', async () => {
  const words = await read('BT /F 10 Tf 10 60 Td (Label) Tj 1 0 Td (Label) Tj ET')
  expect(words.flat().map(([text]) => text)).toEqual(['Label'])
})
