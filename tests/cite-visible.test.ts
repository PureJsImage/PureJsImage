import { expect, it, vi } from 'vitest'
import { cite, openCitation } from '../src/cite/index.ts'
import { collect } from '../src/collect/index.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { drawn } from './helpers/cite.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'

const font = '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>>>'
const print = (text: string, x = 106, y = 56) => `BT /F 10 Tf ${x} ${y} Td (${text}) Tj ET`
const value = print('45')
const ask = { row: 'Pump', heading: 'Load', maxTokens: 16 }
const tag = (text: string, code = value) => `/Span <</ActualText (${text})>> BDC ${code} EMC`
const table = drawn([10, 100, 190, 280], 90, [
  ['Device', 'Load', 'Limit'],
  ['Pump', '', '30'],
  ['Motor', '18', '28'],
])
function report(
  code: string,
  resources = '',
  extra: string[] = [],
  attrs = '',
  catalog = '',
  label = print('Pump', 16),
) {
  const body = table.words
    .filter(([text]) => text !== 'Pump')
    .map(([text, x, y]) => print(text, x, y))
    .join(' ')
  return pageFile(
    `${table.lines} ${body} ${label} ${code}`,
    font + resources,
    extra,
    attrs,
    catalog,
    '800 100',
  )
}
const find = (input: Uint8Array) => cite(input, { find: '45', maxTokens: 16 })

it('gives the printed number and warns about different ActualText across runs', async () => {
  const input = report(tag('71', 'BT /F 10 Tf 106 56 Td (4) Tj (5) Tj ET'))
  const first = (await cite(input, ask)).citations[0]
  expect(first?.value).toMatchObject({ value: 45 })
  expect(first?.notes.join()).toContain('ActualText')
  if (first)
    expect((await openCitation(first, { file: input, maxTokens: 16 })).notes.join()).toContain(
      'ActualText',
    )
  for await (const file of collect([{ name: 'a.pdf', input }], {
    values: { reading: { row: 'Pump', heading: 'Load', unit: '1', max: 50 } },
  })) {
    expect(file.lines[0]).toMatchObject({ state: 'look', value: 45 })
    expect(file.lines[0]).not.toHaveProperty('within')
  }
})
it.each([
  ['-45', '45'],
  ['mW', 'MW'],
  ['+', '-'],
  ['45', ''],
])('keeps printed %s when the replacement says %s', async (printed, replacement) => {
  const paper = await openPdfPages(pageFile(tag(replacement, print(printed, 10)), font))
  const row = await paper.text(1)
  paper.close()
  expect(row.lines[0]?.[0]?.[0]).toBe(printed)
  expect(row.notes.join()).toContain('ActualText')
})
it('accepts spaces and ligatures in a replacement', async () => {
  const paper = await openPdfPages(
    pageFile(`/Span <</ActualText <FEFFFB0100200034>>> BDC ${print('fi4', 10)} EMC`, font),
  )
  const row = await paper.text(1)
  paper.close()
  expect(row.lines.flat().map(([word]) => word)).toEqual(['fi', '4'])
  expect(row.notes.join()).not.toContain('ActualText')
})

const stripe = (x: number, width: number) => `q ${x} 0 ${width} 100 re W n ${value} Q`
it('warns for a cut digit but joins both sides of a stripe', async () => {
  expect((await find(report(stripe(111, 40)))).reason).toContain('clip')
  expect((await find(report(`${stripe(0, 109)} ${stripe(109, 40)}`))).found).toBe('yes')
})
const picture = 'q 16 0 0 12 104 54 cm /I Do Q'
const image = (code: string) =>
  report(code, '/XObject<</I 5 0 R>>', [
    streamObject(
      '/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray',
      '\xcc\xff',
    ),
  ])
it('checks a small picture only when it follows the word', async () => {
  const input = image(`${value} ${picture}`)
  expect((await cite(input, ask)).reason).toContain('covered')
  expect((await find(image(`${picture} ${value}`))).found).toBe('yes')
  for await (const file of collect([{ name: 'a.pdf', input }], {
    values: { reading: { find: '45', unit: '1', max: 30 } },
  })) {
    expect(file.lines[0]?.state).toBe('unclear')
    expect(file.lines[0]).not.toHaveProperty('within')
  }
})
it('warns about a white patch over part of one digit', async () => {
  expect((await find(report(`${value} 1 g 113 55 4 6 re f`))).reason).toContain('covered')
})
it('accepts a background that is painted as a frame around the words', async () => {
  const frame = '90 45 60 30 re 104 53 20 14 re W* n .8 g 90 45 60 30 re f'
  expect((await find(report(`${value} q ${frame} Q`))).found).toBe('yes')
  const whole = '90 45 60 30 re W* n .8 g 90 45 60 30 re f'
  expect((await find(report(`${value} q ${whole} Q`))).reason).toContain('covered')
})
it('warns about a drawn decimal point between digits', async () => {
  const input = report('BT /F 10 Tf 106 56 Td 3 Tc (45) Tj ET 113 56 1.5 1.5 re f')
  expect((await find(input)).reason).toContain('decimal point')
})
it.each(['1 g', '.3 g 12 51 60 15 re f'])(
  'checks the row name against its background with %s',
  async (color) => {
    const input = report(value, '', [], '', '', `q ${color} ${print('Pump', 16)} Q`)
    expect((await cite(input, ask)).reason).toContain('row name')
  },
)
it('checks transparent text over other ink', async () => {
  const input = report(`106 56 6 9 re f /Clear gs ${value}`, '/ExtGState<</Clear<</ca 0>>>>')
  expect((await find(input)).reason).toContain('transparent')
})
it.each([
  ['zero size', value.replace('10 Tf', '0 Tf')],
  ['outside the page', print('45', 810)],
])('omits words of %s', async (_, code) => {
  expect((await find(report(code))).found).not.toBe('yes')
})
it('omits words of a layer that is off', async () => {
  const input = report(
    `/OC /L BDC ${value} EMC`,
    '/Properties<</L 5 0 R>>',
    ['<</Type/OCG/Name(Draft)>>'],
    '',
    '/OCProperties<</OCGs[5 0 R]/D<</OFF[5 0 R]>>>>',
  )
  expect((await find(input)).found).toBe('no')
})
const cover = streamObject(
  `/Type/XObject/Subtype/Form/BBox[0 0 20 14]/Resources<<${font}>>`,
  `1 g 0 0 20 14 re f 0 g ${print('27', 2, 3)}`,
)
it('sees a correction in a form on top of the page', async () => {
  const input = report(`${value} q 1 0 0 1 104 53 cm /X Do Q`, '/XObject<</X 5 0 R>>', [cover])
  expect((await find(input)).reason).toContain('covered')
})
it.each(['Stamp', 'Widget'])('checks the appearance of a %s annotation', async (type) => {
  const input = report(
    value,
    '',
    [
      cover,
      `<</Type/Annot/Subtype/${type}/Rect[104 53 124 67]/F 4/AP<</N 5 0 R>>/FT/Tx/T(Test)/V(27)>>`,
    ],
    '/Annots[6 0 R]',
  )
  expect((await find(input)).reason).toContain('covered')
})

it('checks different digits printed directly on top of one another', async () => {
  const input = report(`${value} ${print('27')}`)
  expect((await find(input)).reason).toContain('overlap')
})
it('accepts a second copy of the same letters over the same picture', async () => {
  const input = image(`${picture} ${value} ${picture} ${value}`)
  expect((await find(input)).found).toBe('yes')
})
it('warns when the row name of a search is invisible', async () => {
  const input = report(value, '', [], '', '', `q 1 g ${print('Pump', 16)} Q`)
  expect((await find(input)).reason).toContain('row name')
})

it('checks a mark between two separately placed digits', async () => {
  const input = report(`${print('4')} ${print('5', 115)} 113 56 1.5 1.5 re f`)
  for (const find of ['4', '5']) {
    const answer = await cite(input, { find, maxTokens: 16 })
    expect(answer.reason).toContain('decimal point')
  }
})

it('checks a clipped digit at the end of an ActualText span', async () => {
  const input = report(`q 0 0 113 100 re W n ${tag('45')} Q`)
  expect((await find(input)).reason).toContain('clip')
})

it('finds a number in UTF-16 and UTF-8 text without TextDecoder', async () => {
  const files = ['<FEFF00340035>', '(\\357\\273\\27745)'].map((text) =>
    report(`/Span <</ActualText ${text}>> BDC ${value} EMC`),
  )
  vi.stubGlobal('TextDecoder', undefined)
  try {
    for (const file of files) expect((await find(file)).found).toBe('yes')
  } finally {
    vi.unstubAllGlobals()
  }
})
