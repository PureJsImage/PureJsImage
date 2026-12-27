import { describe, expect, it } from 'vitest'
import { readTables } from '../src/cite/node.ts'
import type { PageTable } from '../src/cite/table-types.ts'
import { answersOf } from '../src/collect/file.ts'
import { checkedJob } from '../src/collect/job.ts'
import type { Job } from '../src/collect/types.ts'
import { browserInput } from '../src/view/browser-input.ts'
import { drawn, line, rowsOfWords, sheet, type Written } from './helpers/cite.ts'

const x = [72, 182, 292, 402, 512]
/** Tables with lines around their cells, below each other from the top of the page. */
function page(
  tables: readonly { top: number; rows: readonly (readonly string[])[] }[],
  more: readonly Written[] = [],
) {
  const all = tables.map(({ top, rows }) =>
    drawn(x.slice(0, Math.max(...rows.map(({ length }) => length)) + 1), top, rows),
  )
  return sheet(
    [...all.flatMap(({ words }) => words), ...more],
    all.map((one) => one.lines).join(' '),
  )
}
const one = (...rows: readonly (readonly string[])[]) => page([{ top: 700, rows }])
const read = async (file: Uint8Array) => (await readTables(file)).tables
/** "group / row: value value", with "?" behind a value that is not sure. */
const rowsOf = (table: PageTable | undefined) =>
  table?.rows.map(
    ({ group, row, values }) =>
      `${group ? `${group} / ` : ''}${row.join(' > ')}: ${values
        .flatMap(({ isName, text, sure }) => (isName ? [] : `${text}${sure ? '' : '?'}`))
        .join(' ')}`,
  )
async function answer(file: Uint8Array, value: Job['values'][string]) {
  const job = await checkedJob({ values: { it: value } })
  const { lines } = await answersOf({ name: 'one.pdf', host: browserInput(file) }, job, {})
  return lines.map(({ state, text, row }) => [state, text, row])
}

describe('a title between two tables', () => {
  const rows = (unit: string) => [
    ['Mode', unit],
    ['Low', '45'],
    ['High', '82'],
  ]
  it('names the table below it, also when it stands nearer to the one above', async () => {
    const file = page(
      [
        { top: 700, rows: rows('Mass') },
        { top: 606, rows: rows('Current') },
      ],
      [
        ['Table 1. Mass in kg', 72, 706],
        ['Table 2. Current in mA', 72, 626],
      ],
    )
    expect((await read(file)).map(({ title }) => title)).toEqual([
      'Table 1. Mass in kg',
      'Table 2. Current in mA',
    ])
  })
  it('names no table above it when only this title is there', async () => {
    const file = page(
      [
        { top: 700, rows: rows('Mass') },
        { top: 606, rows: rows('Current') },
      ],
      [['Table 2. Current in mA', 72, 626]],
    )
    expect((await read(file)).map(({ title }) => title)).toEqual([
      undefined,
      'Table 2. Current in mA',
    ])
  })
})

describe('the end of the last group', () => {
  const groups = (...last: readonly (readonly string[])[]) =>
    one(
      ['Mode', 'Power (W)', 'Limit (W)'],
      ['Unit A', '', ''],
      ['Low', '45', '60'],
      ['High', '82', '90'],
      ['Unit B', '', ''],
      ['Low', '27', '40'],
      ['High', '51', '70'],
      ...last,
    )
  it('leaves out the total of all rows', async () => {
    const file = groups(['Total', '205', '260'])
    const [table] = await read(file)
    expect(rowsOf(table)?.slice(2)).toEqual([
      'Unit B / Low: 27 40',
      'Unit B / High: 51 70',
      'Total: 205 260',
    ])
    expect(await answer(file, { row: 'Total', heading: 'Power (W)' })).toEqual([
      ['yes', '205', 'Total'],
    ])
    expect(await answer(file, { row: ['Unit B', 'Total'], heading: 'Power (W)' })).not.toEqual([
      ['yes', '205', expect.anything()],
    ])
  })
  it('keeps the total of the group', async () => {
    const [table] = await read(groups(['Total', '78', '110']))
    expect(rowsOf(table)?.at(-1)).toBe('Unit B / Total: 78 110')
  })
  it('gives a note when the numbers do not show whose total it is', async () => {
    const [table] = await read(groups(['Total', '999', '998']))
    expect(rowsOf(table)?.at(-1)).toBe('Unit B / Total: 999? 998?')
    expect(rowsOf(table)?.slice(0, 4).join()).not.toContain('?')
    expect(table?.rows.at(-1)?.values[0]?.notes.join()).toContain(
      'nothing shows whether the row belongs to the group above it or to the whole table',
    )
  })
  it('reads a remark over all columns as no row and no group', async () => {
    const remark = '* All values are averages of 5 runs.'
    const lines = drawn([72, 402], 620, [[remark]])
    const upper = drawn(x.slice(0, 4), 700, [
      ['Mode', 'Power (W)', 'Limit (W)'],
      ['Low', '45', '60'],
      ['High', '82', '90'],
      ['Eco', '12', '20'],
    ])
    const lower = drawn(x.slice(0, 4), 600, [['Boost*', '99', '110']])
    const parts = [upper, lines, lower]
    const [table] = await read(
      sheet(
        parts.flatMap(({ words }) => words),
        parts.map((part) => part.lines).join(' '),
      ),
    )
    expect(rowsOf(table)).toEqual(['Low: 45 60', 'High: 82 90', 'Eco: 12 20', 'Boost*: 99 110'])
    expect(table?.notes.join()).toContain(remark)
  })
})

describe('a text of several lines in one cell', () => {
  it('is no remark, although its last line stands alone and is a sentence', async () => {
    const table = drawn([72, 182, 512], 700, [
      ['Key', 'What it does'],
      ['Fan', ''],
      ['Lamp', 'Turns on.'],
    ])
    const text: Written[] = [
      ['Press it for two seconds. The fan starts', 188, 673, 7],
      ['and stops again after five more minutes.', 188, 664, 7],
    ]
    const [first] = await read(sheet([...table.words, ...text], table.lines))
    expect(
      rowsOf(first)
        ?.slice(-2)
        .map((row) => row.replaceAll('?', '')),
    ).toEqual([
      'Fan: Press it for two seconds. The fan starts and stops again after five more minutes.',
      'Lamp: Turns on.',
    ])
    expect(first?.notes.join()).not.toContain('Not read')
  })
})

describe('a sentence below two parts of a text', () => {
  it('is no remark, because no row of numbers stands above it', async () => {
    const file = sheet(
      [
        ...rowsOfWords([72, 200, 330], 700, [
          ['Key', 'What it does', 'Turns'],
          ['', 'Switches the lock on:', 'its sign'],
          ['', 'and lights up the keys with blue letters.', ''],
          ['Fan', '45', '60'],
          ['Pump', '51', '70'],
          ['Lamp', '12', '20'],
        ]),
      ],
      [712, 694].map((y) => line(66, y, 460, y)).join(' '),
    )
    const said = JSON.stringify(await read(file))
    expect(said).toContain('blue letters')
    expect(said).not.toContain('Not read as rows')
  })
})

describe('numbers beside the name of a row', () => {
  it('stay values when they are readings, also when names come again', async () => {
    const [table] = await read(
      one(
        ['Sample', 'Power (W)', 'Limit (W)'],
        ['Alpha', '42', '60'],
        ['Alpha', '17', '60'],
        ['Alpha', '33', '60'],
        ['Beta', '51', '60'],
      ),
    )
    expect(rowsOf(table)?.map((row) => row.replaceAll('?', ''))).toEqual([
      'Alpha: 42 60',
      'Alpha: 17 60',
      'Alpha: 33 60',
      'Beta: 51 60',
    ])
    expect(table?.notes.join()).toContain('3 rows are called "Alpha"')
  })
  it('name the row when they are the settings of a test', async () => {
    const [table] = await read(
      one(
        ['Mode', 'Frequency (MHz)', 'Power (W)'],
        ['Low', '2412', '42'],
        ['Low', '2437', '17'],
        ['High', '2412', '33'],
        ['High', '2437', '51'],
      ),
    )
    expect(rowsOf(table)?.map((row) => row.replaceAll('?', ''))).toEqual([
      'Low > 2412: 42',
      'Low > 2437: 17',
      'High > 2412: 33',
      'High > 2437: 51',
    ])
  })
})

describe('a row that counts the columns', () => {
  const heads = ['Mode', 'Power (W)', 'Current (A)']
  const rows = [
    ['Low', '45', '1.5'],
    ['High', '82', '2.5'],
  ]
  it.each([
    ['1', '2', '3'],
    ['(1)', '(2)', '(3)'],
    ['a', 'b', 'c'],
  ])('is no reading: %s %s %s', async (...count) => {
    const [table] = await read(one(heads, count, ...rows))
    expect(rowsOf(table)).toEqual(['Low: 45 1.5', 'High: 82 2.5'])
    expect(table?.columns).toEqual([['Power (W)'], ['Current (A)']])
    expect(table?.notes.join()).toContain(`Not read as rows: "${count.join(' ')}".`)
  })
  it('is a line of headings below one wide heading', async () => {
    const body = drawn(x, 660, [
      ['Low', '45', '46', '44'],
      ['High', '82', '81', '83'],
    ])
    const file = sheet(
      [
        ['Mode', 78, 676],
        ['Power (W) in run', 290, 686],
        ...rowsOfWords([188, 298, 408], 666, [['1', '2', '3']]),
        ...body.words,
      ],
      [
        body.lines,
        line(72, 700, 512, 700),
        line(182, 680, 512, 680),
        ...[72, 182, 512].map((at) => line(at, 660, at, 700)),
        ...[292, 402].map((at) => line(at, 660, at, 680)),
      ].join(' '),
    )
    const [table] = await read(file)
    expect(table?.columns.map((names) => names.at(-1))).toEqual(['1', '2', '3'])
    expect(rowsOf(table)).toEqual(['Low: 45 46 44', 'High: 82 81 83'])
  })
  it('is a row when the same row comes again', async () => {
    const [table] = await read(one(heads, ['1', '2', '3'], ['1', '2', '3'], ...rows))
    expect(rowsOf(table)?.map((row) => row.replaceAll('?', ''))).toEqual([
      '1: 2 3',
      '1: 2 3',
      'Low: 45 1.5',
      'High: 82 2.5',
    ])
  })
  it('is a reading when the first column goes on counting', async () => {
    const [table] = await read(
      one(['Step', 'Power (W)', 'Current (A)'], ['1', '2', '3'], ['2', '4', '6'], ['3', '6', '9']),
    )
    expect(rowsOf(table)?.map((row) => row.replaceAll('?', ''))).toEqual([
      '1: 2 3',
      '2: 4 6',
      '3: 6 9',
    ])
  })
})

describe('a quantity in the first column', () => {
  const file = one(
    ['Load (kg)', 'Fan', 'Current (A)'],
    ['45', 'A', '1.5'],
    ['82', 'B', '2.5'],
    ['60', 'C', '1.9'],
  )
  it('has its heading and its place in the table, and names its row', async () => {
    const [table] = await read(file)
    expect(table?.columns).toEqual([['Load (kg)'], ['Fan'], ['Current (A)']])
    expect(table?.rows.map(({ row }) => row)).toEqual([
      ['45', 'A'],
      ['82', 'B'],
      ['60', 'C'],
    ])
    expect(table?.rows[1]?.values[0]).toMatchObject({
      text: '82',
      number: 82,
      unit: 'kg',
      heading: ['Load (kg)'],
      isName: true,
      sure: true,
    })
  })
  it('can be asked by its heading', async () => {
    expect(await answer(file, { row: 'B', heading: 'Load (kg)' })).toEqual([['yes', '82', 'B']])
  })
})

describe('two tables close below each other', () => {
  it('lose no row and no column without a word about it', async () => {
    const upper = drawn([72, 182, 292, 512], 700, [
      ['Emissions test', 'Compliance', 'Place of use'],
      ['Conducted', 'Group 1', 'Uses radio only for its own work'],
      ['Radiated', 'Class B', 'Fits all homes'],
    ])
    const bar = drawn([72, 512], 628, [['Recommended distances for radio equipment']])
    const lower = drawn([72, 182, 292, 402, 512], 608, [
      ['Power (W)', 'to 80 MHz', 'to 800 MHz', 'to 2.5 GHz'],
      ['0.1', '0.38', '0.39', '0.73'],
      ['10', '3.8', '3.9', '7.3'],
    ])
    const parts = [upper, bar, lower]
    const words = parts.flatMap((part) => part.words)
    const tables = await read(sheet(words, parts.map(({ lines }) => lines).join(' ')))
    const said = JSON.stringify(
      tables.map(({ title, columns, nameHeadings, rows, notes }) => [
        title,
        columns,
        nameHeadings,
        rows,
        notes,
      ]),
    )
    expect(words.flatMap(([text]) => (said.includes(text) ? [] : text))).toEqual([])
    const all = tables.flatMap((table) => rowsOf(table) ?? []).map((row) => row.replaceAll('?', ''))
    expect(all.find((row) => row.startsWith('Conducted'))).toContain('Uses radio only')
    expect(all.find((row) => row.startsWith('Radiated'))).toContain('Class B')
  })
})
