import { expect, it } from 'vitest'
import { type CiteOptions, cite as citePage, openCitation } from '../src/cite/node.ts'
import { drawn, line, sheet as page, type Written } from './helpers/cite.ts'

const cite = (file: Uint8Array, options: CiteOptions) =>
  citePage(file, { ...options, maxTokens: 16 })
const sheet = (words: readonly Written[], marks = '') =>
  page(words, `1 0 0 1 0 -55 cm ${marks}`, '', '1000 80')
const read = (text: string, find = text) => cite(sheet([[text, 100, 100]]), { find })
const names = { row: 'Fan', heading: 'Load' }
function table(text: string, extra: readonly Written[] = [], marks = '') {
  const { words, lines } = drawn([60, 150, 250, 350], 120, [
    ['Item', 'Load', 'Rate'],
    ['Fan', text, '35'],
    ['Pump', '17', '28'],
  ])
  if (!marks) return sheet([...words, ...extra], lines)
  const letters = words.map(([word, x, y]) => `1 0 0 1 ${x} ${y} Tm (${word}) Tj`).join(' ')
  return sheet([], `${lines} BT /F 10 Tf ${letters} ET ${marks}`)
}

it('reads grouped numbers and digits drawn in reverse order', async () => {
  for (const [text, value] of [
    ['1 203', 1203],
    ['42 000', 42000],
    ['1 234 567.25', 1234567.25],
  ] as const) {
    const result = await read(text)
    expect(result).toMatchObject({ found: 'yes', citations: [{ value: { value } }] })
    expect(result.citations[0]?.regions[0]?.text).toBe(text)
  }
  const file = sheet([
    ['3', 111.12, 100],
    ['2', 105.56, 100],
    ['1', 100, 100],
  ])
  expect(await cite(file, { find: '123' })).toMatchObject({
    found: 'yes',
    citations: [{ value: { value: 123 } }],
  })
  expect((await cite(file, { find: '2' })).found).not.toBe('yes')
})

it.each([
  ['red', '1 0 0 rg'],
  ['orange', '1 .55 0 rg'],
  ['pale', '.65 g'],
  ['on blue', '0 .69 .94 rg 80 85 90 35 re f 0 g'],
  ['on gray', '.59 g 80 85 90 35 re f 0 g'],
  ['white on dark blue', '.12 .22 .39 rg 80 85 90 35 re f 1 g'],
])('gives a number that is %s without a warning', async (_, color) => {
  const { found, citations } = await cite(sheet([['-42.5', 100, 100]], color), { find: '-42.5' })
  expect({ found, value: citations[0]?.value, notes: citations[0]?.notes }).toMatchObject({
    found: 'yes',
    value: { value: -42.5 },
    notes: expect.not.arrayContaining([expect.stringMatching(/line through|covered/u)]),
  })
})

it('keeps list items and neighboring cells separate', async () => {
  for (const text of ['42, 50', '42   50', '42.']) {
    expect(await read(text, '42')).toMatchObject({
      found: 'yes',
      citations: [{ value: { value: 42 } }],
    })
  }
  const file = sheet(
    [
      ['42', 100, 100],
      ['000', 115, 100],
    ],
    line(113, 80, 113, 125),
  )
  expect((await cite(file, { find: '42 000' })).found).toBe('no')
  expect((await cite(file, { find: '42' })).found).toBe('yes')
})

it('checks both ends of a number and keeps signs and units', async () => {
  for (const text of [
    '42 000',
    '42 1/2',
    '42 - 50',
    '42-17',
    '12:42',
    '42/12/24',
    '42-',
    '<42',
    '~42',
    '\\26142',
    '\\(42\\)',
    '42 \\261 2',
  ])
    expect((await read(text, '42')).found, text).not.toBe('yes')
  for (const [text, unit] of [
    ['42%', '%'],
    ['$42', '$'],
  ] as const)
    expect((await read(text, '42')).citations[0]?.value).toMatchObject({ value: 42, unit })
  const foot = await cite(
    sheet([
      ['42', 100, 100],
      ['1', 111.3, 105, 6],
    ]),
    { find: '42' },
  )
  expect(foot.citations[0]?.notes.join(' ')).toContain('raised')
  expect(foot.citations[0]?.value).toBeUndefined()
})

it('reads a power of ten, including a raised exponent', async () => {
  for (const [text, value] of [
    ['4 x 10^2', 400],
    ['4E2', 400],
    ['4\\26710-2', 0.04],
    ['4 \\327 10\\262', 400],
  ] as const) {
    const file = table(text)
    expect((await cite(file, names)).citations[0]?.value, text).toMatchObject({ value })
    expect((await cite(file, { find: '4' })).found, text).not.toBe('yes')
  }
  const file = table('4 x 10', [['2', 183.4, 90, 6]])
  const [citation] = (await cite(file, names)).citations
  expect(citation?.regions[0]?.text).toBe('4 x 10 2')
  expect(citation?.value).toMatchObject({ value: 400 })
  expect((await cite(file, { find: '4 x 10^2' })).citations[0]?.value).toMatchObject({ value: 400 })
  if (citation) expect((await openCitation(citation, { file, maxTokens: 16 })).same).toBe('yes')
})

it('omits numbers that would turn into infinity or zero', async () => {
  for (const text of ['1e400', '1e-400', '-5E999']) {
    const [citation] = (await read(text)).citations
    expect(citation?.value).toBeUndefined()
    expect(citation?.notes.join(' ')).toContain('range')
  }
  expect((await read('0e-400')).citations[0]?.value).toMatchObject({ value: 0 })
})

it('checks for drawn signs, strikes and white patches', async () => {
  for (const [text, marks, why] of [
    ['42', '1 w 151 89 m 155 89 l S', 'minus'],
    ['42', '1 w 155 89 m 169 89 l S', 'line'],
    ['42', '1.5 w 154 84 m 169 95 l 154 95 m 169 84 l S', 'cross'],
    ['-42', '1 g 155 84 4.5 12 re f', 'covered'],
    ['142', '1 g 155 84 6.5 12 re f', 'covered'],
  ] as const) {
    const page = table(text, [], marks)
    for (const options of [names, { find: text }]) {
      const [citation] = (await cite(page, options)).citations
      expect(citation?.notes.join(' '), marks).toContain(why)
      expect(citation?.value).toBeUndefined()
      if (why === 'minus' && 'find' in options && citation) {
        const again = await openCitation(
          { ...citation, value: { kind: 'words', value: 42 } },
          { file: page, maxTokens: 16 },
        )
        expect(again.same).not.toBe('yes')
        expect(again.notes.join(' ')).toContain('minus')
      }
    }
  }
})

it('keeps a unit below the number inside a ruled cell', async () => {
  const { words, lines } = drawn([20, 100, 180, 260], 125, [
    ['Item', 'Load', 'Rate'],
    ['Fan', '', ''],
    ['Pump', '15', '18'],
  ])
  const file = sheet(
    [...words, ['20', 106, 94, 8], ['66', 186, 94, 8], ['Hz', 106, 85, 8], ['mm', 186, 85, 8]],
    lines,
  )
  const [cell] = (await cite(file, { row: 'Fan', heading: 'Rate' })).citations
  expect(cell?.regions[0]?.text).toBe('66 mm')
  expect(cell?.value).toMatchObject({ value: 66, unit: 'mm' })
})

it('keeps the visible number when nothing covers it', async () => {
  for (const text of ['-42', '142', '42']) {
    const [cell] = (await cite(table(text), names)).citations
    expect(cell?.value).toMatchObject({ value: Number(text) })
  }
})

it('flags a short fraction bar above another number', async () => {
  const file = sheet(
    [
      ['42', 100, 100],
      ['2', 103, 88],
    ],
    '1 w 99 98 m 112 98 l S',
  )
  const result = await cite(file, { find: '42' })
  expect(result.citations[0]?.notes.join(' ')).toContain('fraction')
  expect(result.citations[0]?.value).toBeUndefined()
})

it('keeps two columns of narrow numbers separate', async () => {
  const file = sheet([], 'BT /F 10 Tf 1 0 0 1 111.7 100 Tm (50) Tj 1 0 0 1 100 100 Tm (42) Tj ET')
  expect((await cite(file, { find: '4250' })).found).toBe('no')
  expect((await cite(file, { find: '42' })).found).toBe('yes')
})

it('reads a limit and a trailing minus from PDF replacement text', async () => {
  for (const text of ['226400340032', '003400322212']) {
    const file = sheet(
      [],
      `/Span <</ActualText <FEFF${text}>>> BDC BT /F 10 Tf 100 100 Td (abc) Tj ET EMC`,
    )
    expect((await cite(file, { find: '42' })).found).toBe('unclear')
  }
})

it('keeps pale digits when they are both visible', async () => {
  const [cell] = (await cite(sheet([['37', 100, 100]], '0.85 g'), { find: '37' })).citations
  expect(cell?.value).toMatchObject({ value: 37 })
})
