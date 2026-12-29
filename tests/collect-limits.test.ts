import { expect, it } from 'vitest'
import { cite, openCitation, readTables } from '../src/cite/index.ts'
import { collect, type Job } from '../src/collect/index.ts'
import { readText } from '../src/pdf-pages/node.ts'
import { drawn, rowsOfWords, sheet } from './helpers/cite.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { readerOf, scanOf } from './helpers/scan.ts'

function report(heading: string, text: string, column = '', title = '', second = '') {
  const table = drawn([60, 150, 280, 400, 520], 700, [
    ['Device', heading, 'Unit of measure', 'Status'],
    ...(second ? [['', second, '', '']] : []),
    ['Alpha', text, column, 'OK'],
    ['Beta', '16', column, 'OK'],
  ])
  return sheet([['Table 1. Test results', 60, 742], ...table.words, [title, 60, 714]], table.lines)
}

async function linesOf(input: Uint8Array, values: Job['values']) {
  for await (const result of collect([{ name: 'power.pdf', input }], { values }))
    return result.lines
  throw new Error('The file has no answer.')
}

const reading = { unit: 'W', max: 30 }
const first = async (file: Uint8Array) =>
  (await readTables(file)).tables[0]?.rows.find((row) => row.row.includes('Alpha'))?.values[0]

it.each(['over 45', '45 to 50', 'minus 45', '45 27'])(
  'checks the whole cell for a match in %s',
  async (text) => {
    const file = report('Power (W)', text)
    const lines = await linesOf(file, {
      digits: { find: '45', ...reading },
      named: { row: 'Alpha', heading: 'Power (W)', ...reading },
    })
    expect(lines.map(({ state, within }) => [state, within])).toEqual([
      ['look', undefined],
      ['look', undefined],
    ])
    expect(lines[0]?.notes.join(' ')).toContain(text)
    // The table gives the words of the cell and claims no number.
    const value = await first(file)
    expect([value?.text, value?.number]).toEqual([text, undefined])
  },
)

it.each([
  ['Power (mW)', '45', 'W', '', '', 'unit column'],
  ['Power (mW)', '45', '', '', '(W)', '(W)'],
  ['Power (W)', '45 GU', '', '', '', 'the cell'],
  ['Voltage V', '45 mV', '', '', '', 'the cell'],
  ['Power, W', '45 mW', '', '', '', 'the cell'],
  ['Power (W)', '45', '', 'Units: mW', '', 'above the table'],
  ['Power (W)/m\\262', '45', '', '', '', 'divisor'],
  ['Power (W) per hour', '45', '', '', '', 'divisor'],
  ['Power (W)', '45', '', 'All values in tenths of a watt', '', 'tenths'],
  ['Power (W)', '45', '', 'Units: 0.1 W', '', '0.1 W'],
])(
  'checks %s, %s, %s, %s and %s together',
  async (heading, text, column, title, second, reason) => {
    const file = report(heading, text, column, title, second)
    const field = { row: 'Alpha', heading: heading.replace('\\262', '²'), ...reading }
    const lines = await linesOf(file, { named: field, all: { ...field, each: 'value' } })
    expect(lines.map(({ state, within }) => [state, within])).toEqual([
      ['look', undefined],
      ['look', undefined],
    ])
    const value = await first(file)
    expect(value?.sure).toBe(false)
    expect(value?.notes.join(' ')).toContain(reason)
    expect(lines[0]?.notes.join(' ')).toContain(reason)
  },
)

it('keeps the exponent of a unit separate from a footnote', async () => {
  const file = report('Area', '45 m\\262')
  expect(await first(file)).toMatchObject({ sure: true, number: 45, unit: 'm²' })
  const [line] = await linesOf(file, { area: { find: '45', unit: 'm²', max: 45 } })
  expect(line).toMatchObject({ state: 'yes', within: 'yes' })
})

it('converts agreeing units once and checks them again when the citation opens', async () => {
  const file = report('Power (mW)', '45 mW', 'mW', 'Units: mW')
  const field = { row: 'Alpha', heading: 'Power (mW)', ...reading }
  const lines = await linesOf(file, {
    named: field,
    all: { ...field, each: 'value' },
    digits: { find: '45', ...reading },
  })
  for (const line of lines)
    expect(line).toMatchObject({ state: 'yes', value: 0.045, within: 'yes' })
  expect(await first(file)).toMatchObject({ sure: true, number: 45, unit: 'mW' })
  const [citation] = (await cite(file, { find: '45' })).citations
  expect((await openCitation(JSON.stringify(citation), { file })).same).toBe('yes')
})

it.each([
  ['*', '*'],
  [' a\\)', 'a\\)'],
  [' (1)', '(1)'],
  ['\\271', '1'],
])('points to the note for a marked limit 30%s', async (mark, label) => {
  const table = drawn([60, 170, 280, 390], 700, [
    ['Device', 'Power (W)', 'Limit (W)'],
    ['Alpha', '45', `30${mark}`],
    ['Beta', '16', '30'],
  ])
  const file = sheet([...table.words, [`${label} Use 50 W for this test.`, 60, 608]], table.lines)
  const field = { row: 'Alpha', heading: 'Power (W)', unit: 'W' }
  const [power, limit, each] = await linesOf(file, {
    power: { ...field, max: 'limit' },
    limit: { ...field, heading: 'Limit (W)' },
    each: { ...field, each: 'value', max: { heading: 'Limit (W)' } },
  })
  expect(power?.within).toBeUndefined()
  for (const line of [limit, each]) {
    expect(line?.state).toBe('look')
    expect(line?.within).toBeUndefined()
    expect(line?.notes.join(' ')).toContain('Use 50 W')
  }
})

function spaced(sign: string, angle = 0, after = false, stroke = '') {
  const rows = [
    ['Device', 'Power', 'Limit'],
    ['Alpha', '23.41', '40'],
    ['Beta', '15.17', '52'],
    ['Gamma', '33.77', '44'],
  ]
  const words = rows.flatMap((row, i) =>
    row.map((text, j) => [text, 32 + j * 140, 340 - i * 30, 14] as const),
  )
  return sheet(
    [...words, [sign, after ? 215 : 159, 310, 14]],
    stroke,
    `/Rotate ${angle}`,
    '500 400',
  )
}

it('keeps the words but never compares digits separated from their sign', async () => {
  const file = spaced('-')
  const name = { row: 'Alpha', heading: 'Power' }
  const q = { ...name, unit: '1', min: 0 }
  const lines = await linesOf(file, {
    q,
    name,
    all: { ...q, each: 'value' },
    rows: { heading: 'Power', each: 'row', unit: '1', max: 50 },
    devices: { heading: 'Power', each: 'Device', unit: 'W' },
    limit: { ...q, each: 'value', heading: 'Limit', min: { heading: 'Power' } },
  })
  const readings = lines.filter((line) => line.text === '23.41')
  expect(readings).toHaveLength(5)
  for (const line of readings) {
    expect([line.value, line.state, line.within]).toEqual([undefined, 'look', undefined])
    expect(line.notes.join(' ')).toContain('sign')
    expect(line.citations[0]?.value).toBeUndefined()
    expect(line.picture).toBeDefined()
  }
  const bound = lines.find((line) => line.name === 'limit')
  expect(bound?.notes.join(' ')).toContain('sign')
  expect([bound?.min, bound?.within]).toEqual([undefined, undefined])
  const cell = (await readTables(file)).tables[0]?.rows[0]?.values.find((v) => v.text === '23.41')
  expect([cell?.sure, cell?.number]).toEqual([false, undefined])
  expect(cell?.notes.join(' ')).toContain('sign')
})

it('asks for a look at a sign at the left edge of a wide cell', async () => {
  for (const x of [215, 195, 180]) {
    const file = sheet([
      ['Device', 32, 100],
      ['Power', 232, 100],
      ['Alpha', 32, 80],
      ['-', x, 80],
      ['23.41', 232, 80],
      ['Beta', 32, 60],
      ['15.17', 232, 60],
    ])
    const [line] = await linesOf(file, { q: { row: 'Alpha', heading: 'Power', unit: '1', min: 0 } })
    expect([line?.state, line?.value, line?.within]).toEqual(['look', undefined, undefined])
  }
})

it('keeps the words of a cell that shows its own sign', async () => {
  for (const text of ['(30)', '<23.41', '23.41-', '20 - 23']) {
    const file = sheet([
      ['Device', 32, 100],
      ['Power', 132, 100],
      ['Alpha', 32, 80],
      [text, 132, 80],
      ['Beta', 32, 60],
      ['15.17', 132, 60],
    ])
    const name = { row: 'Alpha', heading: 'Power' }
    const lines = await linesOf(file, { name, q: { ...name, unit: '1', min: 0 } })
    expect(lines.map((line) => [line.value, line.within])).toEqual([
      [text, undefined],
      [text, undefined],
    ])
  }
})

it('checks separate signs on both sides and a drawn minus on a turned page', async () => {
  for (const file of [
    spaced('-', 90),
    spaced('-', 180, true),
    spaced('\\261'),
    spaced('<'),
    spaced('', 270, false, '1.2 w 165 314 m 171 314 l S'),
  ]) {
    for (const query of [{ row: 'Alpha', heading: 'Power' }, { find: '23.41' }]) {
      const [citation] = (await cite(file, query)).citations
      expect(citation?.value).toBeUndefined()
      expect(citation?.notes.join(' ')).toContain('No number')
    }
  }
})

it('checks a sign returned as a separate word by a scan reader', async () => {
  const original = spaced('-')
  const scan = await scanOf(original)
  for (const sign of ['−', '≤']) {
    const words = readerOf(original, (word) => (word.text === '-' ? { ...word, text: sign } : word))
    const [one] = (await cite(scan, { row: 'Alpha', heading: 'Power', words })).citations
    if (sign === '−') expect(one?.value?.value).toBe(-23.41)
    else {
      expect(one?.value).toBeUndefined()
      expect(one?.notes.join(' ')).toContain('No number')
    }
    const cells = (await readTables(scan, { words })).tables.flatMap((t) =>
      t.rows.flatMap((row) => row.values),
    )
    const cell = cells.find((v) => v.text.includes('23.41'))
    if (sign === '−') expect(cell?.number).toBe(-23.41)
    else {
      expect(cell?.number).toBeUndefined()
      expect(cell?.notes.join(' ')).toContain('No number')
    }
  }
})

it('leaves a dash in a separate column aligned with the units above', async () => {
  const file = sheet(
    [
      ['Device', 10, 100],
      ['Min', 70, 100],
      ['Power', 122, 100],
      ['Beta', 10, 80],
      ['27.1 Nm', 70, 80],
      ['21.9 Nm', 122, 80],
      ['Alpha', 10, 60],
      ['-', 99, 60],
      ['16.8 Nm', 122, 60],
      ['Gamma', 10, 40],
      ['13.8 Nm', 70, 40],
      ['42.0 Nm', 122, 40],
    ],
    '',
    '',
    '210 130',
  )
  const cells = (await readTables(file)).tables[0]?.rows.find((r) =>
    r.row.includes('Alpha'),
  )?.values
  expect(cells?.map((v) => [v.text, v.number])).toEqual([
    ['-', undefined],
    ['16.8 Nm', 16.8],
  ])
})

it.each([
  ['page number above the dash', '23.41', '1', 0, 0, ''],
  ['raised dash', '23.41', '1', 0, 7, ''],
  ['raised dash on a turned page', '23.41', '1', 90, 7, ''],
  ['stroke five points away', '23.41', '1', 180, 0, '1.2 w 160 84 m 167 84 l S'],
  ['stroke before a unit', '23.41W', 'W', 270, 0, '1.2 w 163 84 m 170 84 l S'],
  ['stroke before dollars', '$23.41', '$', 0, 0, '1.2 w 163 84 m 170 84 l S'],
  ['dash before dollars', '$23.41', '$', 0, 0, ''],
] as const)('checks a %s in the table, text and job', async (_, text, unit, turn, lift, stroke) => {
  const file = sheet(
    [
      ['Device', 32, 110, 14],
      ['Power', 172, 110, 14],
      ['Alpha', 32, 80, 14],
      [text, 172, 80, 14],
      ['Beta', 32, 50, 14],
      ['15.17', 172, 50, 14],
      [stroke ? '' : '-', 159, 80 + lift, 14],
      [!stroke && !lift && unit === '1' ? '7' : '', 159, 135, 14],
    ],
    stroke,
    `/Rotate ${turn}`,
    '270 160',
  )
  const [answer, searched] = await linesOf(file, {
    q: { row: 'Alpha', heading: 'Power', unit, min: 0 },
    digits: { find: '23.41', unit, min: 0 },
  })
  // A search that includes the sign in its words is an inexact match.
  if (stroke || (lift && turn === 0)) {
    expect([searched?.state, searched?.value, searched?.within]).toEqual([
      'look',
      undefined,
      undefined,
    ])
    expect(searched?.notes.join(' ')).toContain('sign')
  } else {
    expect(searched?.text).toContain('-')
    expect(searched?.state).toBe('unclear')
    expect(searched?.value).toBeUndefined()
  }
  expect([answer?.state, answer?.value, answer?.within]).toEqual(['look', undefined, undefined])
  expect(answer?.notes.join(' ')).toContain('sign')
  const [found] = (await cite(file, { find: '23.41' })).citations
  expect(found).toBeDefined()
  expect(found?.value).toBeUndefined()
  const cell = (await readTables(file)).tables[0]?.rows
    .flatMap((r) => r.values)
    .find((v) => v.text === text)
  expect(cell?.number).toBeUndefined()
  expect(cell?.notes.join(' ')).toContain('sign')
  const { value: page } = await readText([{ name: 'test.pdf', input: file }]).next()
  if (!page || !('lines' in page)) throw new Error('Missing page')
  expect(
    page.doubts.some(
      ({ line, word, reason }) => reason.includes('sign') && page.lines[line]?.[word]?.[0] === text,
    ),
  ).toBe(true)
})

it('needs a heading or two other rows to treat a dash as an empty column', async () => {
  for (const low of ['', 'Low']) {
    const file = sheet(
      [
        ['Device', 32, 110, 14],
        [low, 130, 110, 14],
        ['Power', 172, 110, 14],
        ['Alpha', 32, 80, 14],
        ['-', 159, 80, 14],
        ['23.41', 172, 80, 14],
        ['Beta', 32, 50, 14],
        ['22', 148, 50, 14],
        ['15.17', 172, 50, 14],
      ],
      '',
      '',
      '270 140',
    )
    const { value: page } = await readText([{ name: 'low.pdf', input: file }]).next()
    if (!page || !('lines' in page)) throw new Error('Missing page')
    expect(page.doubts.some(({ reason }) => reason.includes('sign'))).toBe(!low)
  }
})

it('leaves a leader, a border and an underline out of the amount', async () => {
  const file = spaced(
    '',
    0,
    false,
    '1 w 141 314 m 148 314 l 151 314 m 158 314 l 161 314 m 168 314 l S 170 295 m 170 325 l S 172 308 m 210 308 l S',
  )
  const [one] = (await cite(file, { row: 'Alpha', heading: 'Power' })).citations
  expect(one?.value?.value).toBe(23.41)
  expect(one?.notes.join(' ')).not.toContain('sign')
})

it('keeps a minus under the first word of a heading', async () => {
  const file = sheet(
    [
      ['Device', 32, 110, 14],
      ['Net', 140, 110, 14],
      ['Power', 172, 110, 14],
      ['Alpha', 32, 80, 14],
      ['-', 159, 80, 14],
      ['23.41', 172, 80, 14],
      ['Beta', 32, 50, 14],
      ['15.17', 172, 50, 14],
    ],
    '120 30 m 120 130 l S 220 30 m 220 130 l S',
    '',
    '260 140',
  )
  const [line] = await linesOf(file, { q: { row: 'Alpha', heading: 'Power', unit: '1', min: 0 } })
  expect(line?.value).toBeUndefined()
  expect(line?.notes.join(' ')).toContain('sign')
})

it('checks a minus nearer to the amount in the preceding column', async () => {
  const file = sheet(
    [
      ['Device', 32, 110, 14],
      ['Low', 120, 110, 14],
      ['Power', 172, 110, 14],
      ['Alpha', 32, 80, 14],
      ['18', 130, 80, 14],
      ['-', 152, 80, 14],
      ['23.41', 172, 80, 14],
      ['Beta', 32, 50, 14],
      ['18', 130, 50, 14],
      ['15.17', 172, 50, 14],
    ],
    '148 30 m 148 130 l S',
    '',
    '260 140',
  )
  const [line] = await linesOf(file, { q: { row: 'Alpha', heading: 'Power', unit: '1', min: 0 } })
  expect([line?.state, line?.value, line?.within]).toEqual(['look', undefined, undefined])
  expect(line?.notes.join(' ')).toContain('sign')
})

it('checks short and long thin strokes and leaves out a square bullet', async () => {
  for (const length of [3.5, 14, 5]) {
    const square = length === 5
    const file = spaced('', 90, false, `${166 - length} 313 ${length} ${square ? 5 : 1.2} re f`)
    const [line] = await linesOf(file, { q: { row: 'Alpha', heading: 'Power', unit: '1', min: 0 } })
    expect(line?.value).toBe(square ? 23.41 : undefined)
    expect(line?.notes.some((n) => n.includes('sign'))).toBe(!square)
  }
})

it.each(['00AD', '2010'])('checks a standalone printed U+%s on a turned page', async (code) => {
  const file = pageFile(
    'BT /F 14 Tf 15 80 Td (Name) Tj 125 0 Td (Power) Tj -125 -30 Td (Alpha) Tj 110 0 Td (-) Tj 15 0 Td (23.41) Tj -125 -30 Td (Beta) Tj 125 0 Td (15.17) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding/ToUnicode 5 0 R>>>>',
    [streamObject('', `1 beginbfchar <2D> <${code}> endbfchar`)],
    '/Rotate 90',
    '',
    '220 110',
  )
  const { value: page } = await readText([{ name: 'sign.pdf', input: file }]).next()
  if (!page || !('lines' in page)) throw new Error('Missing page')
  expect(page.lines.flat().map((w) => w[0])).toContain(
    String.fromCharCode(Number.parseInt(code, 16)),
  )
  expect(page.doubts.some((d) => d.reason.includes('sign'))).toBe(true)
  const [line] = await linesOf(file, { q: { row: 'Alpha', heading: 'Power', unit: '1', min: 0 } })
  expect(line?.notes.join(' ')).toContain('sign')
  expect(line?.value).toBeUndefined()
})

it('checks a minus between a unit and the next amount', async () => {
  const file = sheet(
    [
      ['Device', 26, 175, 12],
      ['Mass', 235, 175, 12],
      ['Score', 360, 175, 12],
      ['Foxtrot', 26, 154, 12],
      ['56 kg', 228, 154, 12],
      ['-', 305, 154, 12],
      ['15.16', 362, 154, 12],
      ['Golf', 26, 133, 12],
      ['80 kg', 228, 133, 12],
      ['7.50', 369, 133, 12],
    ],
    '299 120 m 299 190 l S',
    '/Rotate 270',
    '430 210',
  )
  const [score] = await linesOf(file, {
    score: { row: 'Foxtrot', heading: 'Score', unit: '1', min: 0 },
  })
  expect([score?.state, score?.value, score?.within]).toEqual(['look', undefined, undefined])
  expect(score?.notes.join(' ')).toContain('sign')
})

it('keeps a right-aligned count before a dash in the next column', async () => {
  for (const rule of ['', '195 12 m 195 84 l S']) {
    for (const amount of ['24 kg', '']) {
      const file = sheet(
        [
          ['Device', 20, 68, 12],
          ['Count', 156, 68, 12],
          ['Mass', 222, 68, 12],
          ['Beta', 20, 44, 12],
          ['32', 175, 44, 12],
          ['-', 201, 44, 12],
          [amount, 222, 44, 12],
          ['Gamma', 20, 20, 12],
          ['33', 175, 20, 12],
          ['25 kg', 222, 20, 12],
        ],
        rule,
        '',
        '300 96',
      )
      const [count] = await linesOf(file, {
        count: { row: 'Beta', heading: 'Count', unit: '1', min: 0 },
      })
      expect(count).toMatchObject({ value: 32, state: 'yes', within: 'yes', notes: [] })
    }
  }
})

it('checks a trailing minus before a column of text', async () => {
  const file = sheet(
    [
      ['Device', 20, 178, 12],
      ['Power', 337, 178, 12],
      ['Status', 432, 178, 12],
      ['Alpha', 20, 154, 12],
      ['15.16', 362, 154, 12],
      ['-', 405, 154, 12],
      ['Done', 432, 154, 12],
      ['Beta', 20, 130, 12],
      ['36.57', 362, 130, 12],
      ['Open', 432, 130, 12],
    ],
    '',
    '/Rotate 270',
    '621 254',
  )
  const { value: page } = await readText([{ name: 'ledger.pdf', input: file }]).next()
  if (!page || !('lines' in page)) throw new Error('Missing page')
  expect(
    page.doubts.some(
      ({ line, word, reason }) =>
        reason.includes('sign') && page.lines[line]?.[word]?.[0] === '15.16',
    ),
  ).toBe(true)

  // The reader puts this minus on a line of its own.
  const values = { power: { row: 'Alpha', heading: 'Power', unit: '1', min: 0 } }
  const found = await collect([{ name: 'ledger.pdf', input: file }], { values }).next()
  expect(found.value?.lines[0]).toMatchObject({ state: 'look' })
  expect(found.value?.lines[0]?.value).toBeUndefined()
})

it('uses the cell border for a stored minus and checks strokes on both sides', async () => {
  const power = { heading: 'Power (W)', unit: 'W', min: 0 }
  const words = [
    ['Device', 20, 168, 12],
    ['Power (W)', 145, 168, 12],
    ['Limit (W)', 265, 168, 12],
    ['Alpha', 20, 143, 12],
    ['15.16', 150, 143, 12],
    ['-', 194, 143, 12],
    ['40', 265, 143, 12],
    ['Beta', 20, 118, 12],
    ['35.92', 150, 118, 12],
    ['41', 265, 118, 12],
    ['Gamma', 20, 93, 12],
    ['64.19', 150, 93, 12],
    ['52', 265, 93, 12],
    ['Delta', 20, 68, 12],
    ['27.10', 150, 68, 12],
    ['53', 265, 68, 12],
    ['Eta', 20, 43, 12],
    ['18.25', 182, 43, 12],
    ['-', 225, 43, 12],
    ['Zeta', 20, 18, 12],
    ['23.41', 182, 18, 12],
  ] as const
  const rules = [
    '0.6 w',
    ...[10, 100, 220, 340].map((x) => `${x} 10 m ${x} 185 l S`),
    ...[10, 35, 60, 85, 110, 135, 160, 185].map((y) => `10 ${y} m 340 ${y} l S`),
    '1.2 w 184 122 m 191 122 l S',
    '139 97 m 146 97 l 142.5 93.5 m 142.5 100.5 l S',
    '184 72 m 191 72 l 187.5 68.5 m 187.5 75.5 l S',
    '225 22 m 232 22 l S',
  ].join(' ')
  const input = sheet(words, rules, '/Rotate 270', '380 205')
  const lines = await linesOf(input, { power: { ...power, each: 'row' } })
  for (const line of lines.slice(0, 4)) {
    expect(line.state).toBe('look')
    expect(line.value).toBeUndefined()
    expect(line.notes.join(' ')).toContain('sign')
  }
  expect(lines.slice(4).map((line) => line.value)).toEqual([18.25, 23.41])
  const cells = (await readTables(input)).tables[0]?.rows.map((row) => row.values[0])
  expect(cells?.map((cell) => [cell?.number, cell?.notes.join(' ').includes('sign')])).toEqual([
    [undefined, true],
    [undefined, true],
    [64.19, true],
    [27.1, true],
    [18.25, false],
    [23.41, false],
  ])

  // The dash in the next cell must not hide a drawn minus before the amount.
  const both = sheet([...words, ['-', 225, 18, 12]], `${rules} 165 22 m 172 22 l S`, '', '380 205')
  const last = (await readTables(both)).tables[0]?.rows.at(-1)?.values[0]
  expect(last?.number).toBeUndefined()
  expect(last?.notes.join(' ')).toContain('sign')
})

it('checks a separate sign only inside its ruled cell on a turned page', async () => {
  const input = sheet(
    [
      ['Device', 12, 93, 12],
      ['Power (W)', 77, 93, 12],
      ['Load (W)', 155, 93, 12],
      ['Alpha', 12, 68, 12],
      ['15.16', 82, 68, 12],
      ['-', 126, 68, 12],
      ['81.39', 155, 68, 12],
      ['Beta', 12, 43, 12],
      ['23.41', 82, 43, 12],
      ['+', 116, 43, 12],
      ['41.12', 155, 43, 12],
      ['Gamma', 12, 18, 12],
      ['35.92', 82, 18, 12],
      ['52.91', 155, 18, 12],
    ],
    [
      '0.6 w',
      ...[5, 70, 143, 220].map((x) => `${x} 10 m ${x} 110 l S`),
      ...[10, 35, 60, 85, 110].map((y) => `5 ${y} m 220 ${y} l S`),
    ].join(' '),
    '/Rotate 270',
    '230 116',
  )
  const answer = await cite(input, { find: '15.16' })
  expect(answer.found).toBe('unclear')
  expect(answer.citations[0]?.value).toBeUndefined()
  expect(answer.citations[0]?.notes.join(' ')).toContain('sign')

  const cells = (await readTables(input)).tables.flatMap((t) => t.rows.flatMap((r) => r.values))
  expect(cells.find((v) => v.text === '81.39')).toMatchObject({ number: 81.39, sure: true })
  const plus = cells.find((v) => v.text.includes('23.41'))
  expect(plus).toMatchObject({ number: 23.41, sure: false })
  expect(plus?.notes.join(' ')).toContain('sign')
})

it('keeps an amount on its own line upright with its sign', async () => {
  const input = sheet(
    [
      ['Name', 35, 55],
      ['Price', 68, 55],
      ['91.25', 35, 33],
      ['-', 63, 33],
      ['$94.94', 93, 26],
      ['Beta', 35, 10],
      ['$16.30', 65, 10],
    ],
    '',
    '/Rotate 180',
    '145 105',
  )
  const answer = await cite(input, { find: '94.94' })
  expect(answer.found).toBe('unclear')
  expect(answer.citations[0]?.value).toBeUndefined()
  expect(answer.citations[0]?.notes.join(' ')).toContain('sign')
})

it('checks a trailing minus before a distant amount in a named row', async () => {
  const file = sheet(
    rowsOfWords([9, 60, 97, 145], 65, [
      ['Device', 'Power (W)', '', 'Load (W)'],
      ['Alpha', '15.16', '-', '81.39'],
      ['Beta', '23.41', '', '41.12'],
      ['Gamma', '35.92', '', '52.91'],
    ]),
    '',
    '/Rotate 270',
    '198 80',
  )
  const [power] = await linesOf(file, {
    power: { row: 'Alpha', heading: 'Power', unit: 'W', min: 0 },
  })
  expect([power?.state, power?.value, power?.within]).toEqual(['look', undefined, undefined])
  expect(power?.notes.join(' ')).toContain('sign')
})

it('keeps one heading when row names stand alone on an upside-down page', async () => {
  const file = sheet(
    rowsOfWords([15, 114, 125, 169], 137, [
      ['Device', '', 'Power (W)'],
      ['Alpha', '', '48.40'],
      ['Beta', '-', '206.41'],
      ['Gamma', '+', '29.42'],
      ['Delta', '', '522.43', '-'],
      ['Epsilon', '', '76.44', '+'],
      ['Zeta', '', '685.47'],
      ['Eta', '', '-866.49'],
    ]),
    '',
    '/Rotate 180',
    '196 155',
  )
  const { tables } = await readTables(file)
  expect(tables).toHaveLength(1)
  expect(
    tables[0]?.rows.slice(-2).map(({ values }) => [values[0]?.number, values[0]?.unit]),
  ).toEqual([
    [685.47, 'W'],
    [-866.49, 'W'],
  ])
})

it('does not count a sign in the next row as another column', async () => {
  const file = sheet(
    rowsOfWords([9, 57, 115, 160], 65, [
      ['Device', 'Load', 'Power (W)'],
      ['Alpha', '11.21', '344.51', '-'],
      ['Beta', '22.21', '125.55', '+'],
      ['Gamma', '33.21', '365.19'],
    ]),
    '',
    '',
    '180 80',
  )
  const [line] = await linesOf(file, {
    power: { row: 'Alpha', heading: 'Power', unit: 'W', min: 0 },
  })
  expect([line?.state, line?.value, line?.within]).toEqual(['look', undefined, undefined])
  expect(line?.notes.join(' ')).toContain('Check the sign')
})

it('checks a trailing minus even when the next cell holds a dash', async () => {
  const file = sheet(
    rowsOfWords([9, 57, 115, 160, 224], 65, [
      ['Device', 'Load', 'Power (W)', '', 'Peak (W)'],
      ['Alpha', '11.21', '344.51', '-', '-'],
      ['Beta', '22.21', '125.55', '', '56.12'],
      ['Gamma', '33.21', '365.19', '', '52.91'],
    ]),
    '',
    '',
    '275 80',
  )
  const answer = await cite(file, { row: 'Alpha', heading: 'Power (W)' })
  expect(answer.citations[0]?.value).toBeUndefined()
  expect(answer.citations[0]?.notes.join(' ')).toContain('Check the sign')
})

it('keeps a stamp upright on a page turned by 180 degrees', async () => {
  const file = sheet(
    rowsOfWords([10, 85], 78, [
      ['Name', 'Power'],
      ['Alpha', '15.16'],
      ['Beta', '41.20'],
    ]),
    'BT /F 10 Tf -1 0 0 -1 120 10 Tm (PAID) Tj ET',
    '/Rotate 180',
    '160 95',
  )
  const answer = await cite(file, { find: 'PAID' })
  expect(answer.found).toBe('yes')
  expect(answer.citations[0]?.turn).toBeUndefined()
})

const cellRules = (style = '0.6 w', columns = [12, 118, 333]) =>
  [
    style,
    ...columns.map((x) => `${x} 40 m ${x} 130 l S`),
    ...[40, 70, 100, 130].map((y) => `12 ${y} m 333 ${y} l S`),
    '0 G [] 0 d 1.1 w',
  ].join(' ')
const cellWords = [
  ['Device', 32, 110, 14],
  ['Power', 272, 110, 14],
  ['Alpha', 32, 80, 14],
  ['23.41', 272, 80, 14],
  ['Beta', 32, 50, 14],
  ['15.17', 272, 50, 14],
] as const
type CellWord = readonly [string, number, number, number]
const dollar = ['$', 262, 80, 14] as const
const besideLabel = (label: number) =>
  cellWords.map(
    ([text, x, y, size]): CellWord => [text, x > 200 ? 136 : text === 'Alpha' ? label : x, y, size],
  )
const atLeft = cellWords.map(([text, x, y, size]): CellWord => [text, x > 200 ? 150 : x, y, size])

it.each<[name: string, words: readonly CellWord[], drawing: string]>([
  ['drawn at the left edge', cellWords, `${cellRules()} 125 84 m 132 84 l S`],
  ['drawn after the amount', atLeft, `${cellRules()} 315 84 m 322 84 l S`],
  ['drawn inside pale lines', cellWords, `${cellRules('0.4 w 0.8 G')} 125 84 m 132 84 l S`],
  ['drawn inside dashed lines', cellWords, `${cellRules('0.6 w [3 3] 0 d')} 125 84 m 132 84 l S`],
  ['drawn before a dollar sign', [...cellWords, dollar], `${cellRules()} 248 84 m 255 84 l S`],
  ['drawn after a unit', [...atLeft, ['W', 190, 80, 14]], `${cellRules()} 315 84 m 322 84 l S`],
  ['typed at the left edge', [...cellWords, ['-', 125, 80, 14]], cellRules()],
  ['typed after the amount', [...atLeft, ['-', 320, 80, 14]], cellRules()],
  ['typed before a dollar sign', [...cellWords, dollar, ['-', 125, 80, 14]], cellRules()],
  [
    'typed after the amount inside dashed lines',
    [...atLeft, ['-', 320, 80, 14]],
    cellRules('0.6 w [3 2] 0 d'),
  ],
  [
    'drawn beside a label that touches the border',
    besideLabel(83),
    `${cellRules()} 124 84 m 131 84 l S`,
  ],
  [
    'drawn between a pale border and the number',
    besideLabel(80.7),
    `${cellRules('0.6 w 0.75 G')} 120 84 m 127 84 l S`,
  ],
  [
    'drawn beside a pale box behind the digits',
    cellWords,
    `0.9 0.95 1 rg 270 77 38 16 re f 0 g ${cellRules()} 256 84 m 263 84 l S`,
  ],
  [
    'drawn after a separate percent sign',
    [...atLeft, ['%', 190, 80, 14]],
    `${cellRules()} 212 84 m 219 84 l S`,
  ],
  [
    'typed far after a separate percent sign',
    [...atLeft, ['%', 190, 80, 14], ['-', 315, 80, 14]],
    cellRules(),
  ],
])('finds a minus far from its number in a ruled cell: %s', async (name, words, drawing) => {
  for (const turn of [0, 270]) {
    const input = sheet(words, drawing, `/Rotate ${turn}`, '430 170')
    const [line] = await linesOf(input, {
      q: { row: 'Alpha', heading: 'Power', unit: '1', min: 0 },
    })
    expect(typeof line?.value).not.toBe('number')
    expect([line?.state, line?.within]).toEqual(['look', undefined])
    for (const query of [{ row: 'Alpha', heading: 'Power' }, { find: '23.41' }]) {
      const [found] = (await cite(input, query)).citations
      expect(found?.value).toBeUndefined()
      expect(found?.notes.join(' ')).toContain('sign')
    }
    const cells = (await readTables(input)).tables.flatMap((t) => t.rows.flatMap((r) => r.values))
    expect(cells.find((v) => v.text.includes('23.41'))).toMatchObject({ sure: false })
    expect(cells.some((v) => v.number === 23.41)).toBe(false)
    if (!name.startsWith('drawn')) continue
    const { value: page } = await readText([{ name: 'far.pdf', input }]).next()
    if (!page || !('lines' in page)) throw new Error('Missing page')
    expect(page.doubts.some(({ reason }) => reason.includes('sign'))).toBe(true)
  }
})

it.each<[name: string, words: readonly CellWord[], drawing: string]>([
  ['a stroke in the cell beside it', cellWords, `${cellRules()} 100 84 m 107 84 l S`],
  [
    'a stroke behind the dashed border next to it',
    cellWords,
    `${cellRules('0.6 w [3 2] 0 d', [12, 118, 312, 333])} 320 84 m 327 84 l S`,
  ],
  [
    'a stroke in the rows around it',
    cellWords,
    `${cellRules()} 125 114 m 132 114 l 125 54 m 132 54 l S`,
  ],
  ['a long line', cellWords, `${cellRules()} 125 84 m 165 84 l S`],
  [
    'a row of dashes',
    cellWords,
    `${cellRules()} ${Array.from({ length: 12 }, (_, i) => `${125 + 11 * i} 84 m ${132 + 11 * i} 84 l`).join(' ')} S`,
  ],
  ['a far plus', cellWords, `${cellRules()} 125 84 m 132 84 l 128.5 80.5 m 128.5 87.5 l S`],
  [
    'an empty column inside the outer border',
    [...cellWords, ['Low', 160, 110, 14], ['14.2', 160, 50, 14]],
    `${cellRules('0.6 w', [12, 333])} 165 84 m 172 84 l S`,
  ],
  [
    'a typed dash in an empty column',
    [...cellWords, ['Low', 160, 110, 14], ['14.2', 160, 50, 14], ['-', 165, 80, 14]],
    cellRules('0.6 w', [12, 333]),
  ],
])('keeps a number with %s', async (_, words, drawing) => {
  const input = sheet(words, drawing, '', '430 170')
  const [line] = await linesOf(input, { q: { row: 'Alpha', heading: 'Power', unit: '1', min: 0 } })
  expect(line).toMatchObject({ value: 23.41, state: 'yes', within: 'yes' })
  const cells = (await readTables(input)).tables[0]?.rows.find((r) =>
    r.row.includes('Alpha'),
  )?.values
  expect(cells?.find((v) => v.text === '23.41')).toMatchObject({ number: 23.41 })
  expect(cells?.flatMap((v) => v.notes).join(' ')).not.toContain('sign')
})

it('does not take the dash behind another number for a sign', async () => {
  const words: CellWord[] = [...cellWords, ['11.2', 125, 80, 14], ['-', 160, 80, 14]]
  const input = sheet(words, cellRules('0.6 w [3 2] 0 d'), '', '430 170')
  const [found] = (await cite(input, { find: '23.41' })).citations
  expect(found?.value?.value).toBe(23.41)
  const cells = (await readTables(input)).tables.flatMap((t) => t.rows.flatMap((r) => r.values))
  expect(cells.find((v) => v.text === '23.41')?.number).toBe(23.41)
})

it('checks for a minus after a number with a space in it', async () => {
  const words = atLeft.map(
    ([text, x, y, size]): CellWord => [text === '23.41' ? '1 234.5' : text, x, y, size],
  )
  const input = sheet(words, `${cellRules()} 199 84 m 206 84 l S`, '', '430 170')
  const [found] = (await cite(input, { row: 'Alpha', heading: 'Power' })).citations
  expect(found?.value).toBeUndefined()
  expect(found?.notes.join(' ')).toContain('sign')
})

it('checks for a drawn minus beside small type on a large page', async () => {
  const words: CellWord[] = [
    ['Device', 47, 435, 7],
    ['Power', 152, 435, 7],
    ['Alpha', 47, 421, 7],
    ['23.41', 152, 421, 7],
    ['Beta', 47, 407, 7],
    ['15.17', 152, 407, 7],
  ]
  const lines = [
    '0.5 w',
    ...[40, 89, 187].map((x) => `${x} 402.8 m ${x} 444.8 l S`),
    ...[402.8, 416.8, 430.8, 444.8].map((y) => `40 ${y} m 187 ${y} l S`),
    '143.6 423.1 m 147.1 423.1 l S',
  ].join(' ')
  const cells = (await readTables(sheet(words, lines, '', '1191 842'))).tables.flatMap((table) =>
    table.rows.flatMap((row) => row.values),
  )
  expect(cells.find((cell) => cell.text === '23.41')?.number).toBeUndefined()
  expect(cells.find((cell) => cell.text === '15.17')?.number).toBe(15.17)
})
