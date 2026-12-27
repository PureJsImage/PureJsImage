import { describe, expect, it } from 'vitest'
import { cite, openCitation, readTables } from '../src/cite/node.ts'
import type { PageTable, TablesAnswer, TableValue } from '../src/cite/table-types.ts'
import { answersOf } from '../src/collect/file.ts'
import { checkedJob } from '../src/collect/job.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { browserInput } from '../src/view/browser-input.ts'
import { drawn, sheet, sheets } from './helpers/cite.ts'
import { mergedTable, powerReport, powerTable, twoPages } from './helpers/merged-table.ts'

const only = ({ tables }: TablesAnswer): PageTable => {
  const [table, ...others] = tables
  if (!table || others.length) throw new Error(`${tables.length} tables`)
  return table
}
const valuesOf = (table: PageTable) =>
  table.rows.flatMap(({ values }) => values.filter(({ isName }) => !isName))
const short = ({ row, heading, text }: TableValue) =>
  `${row.join('/')} | ${heading.join('/')} | ${text}`

describe('readTables', () => {
  it('joins a merged name and a merged limit to each row', async () => {
    const answer = await readTables(powerReport(), { row: 'Standby power' })
    const table = only(answer)
    expect(table).toMatchObject({ page: 1, title: 'Table 1. Power of the lamp', kind: 'table' })
    expect(valuesOf(table).map(short)).toEqual([
      'Standby power/No load | Measured (mW)/Unit 1 | 412',
      'Standby power/No load | Measured (mW)/Unit 2 | 433',
      'Standby power/No load | Measured (mW)/Unit 3 | 398',
      'Standby power/No load | Limit (mW) | 500',
      'Standby power/Half load | Measured (mW)/Unit 1 | 455',
      'Standby power/Half load | Measured (mW)/Unit 2 | 512',
      'Standby power/Half load | Measured (mW)/Unit 3 | -',
      'Standby power/Half load | Limit (mW) | 500',
      'Standby power/Full load | Measured (mW)/Unit 1 | ',
      'Standby power/Full load | Measured (mW)/Unit 2 | 487',
      'Standby power/Full load | Measured (mW)/Unit 3 | 530',
      'Standby power/Full load | Limit (mW) | 500',
    ])
    const readings = valuesOf(table).filter(({ text }) => /^\d/u.test(text))
    expect(readings.every(({ sure, unit }) => sure && unit === 'mW')).toBe(true)
    // A dash and an empty cell stay in the list, with a note.
    for (const text of ['-', ''])
      expect(valuesOf(table).find((value) => value.text === text)).toMatchObject({
        sure: true,
        notes: [expect.stringMatching(text ? /can mean that it has no value/u : /is empty/u)],
      })
    // The same cell stands in each row, and says which rows it goes over.
    const limits = valuesOf(table).filter(({ heading }) => heading[0] === 'Limit (mW)')
    expect(new Set(limits.map(({ region }) => region.y)).size).toBe(1)
    expect(limits[0]?.rows).toHaveLength(3)
    expect(answer.pagesWithoutTables).toEqual([])
  })

  it('has a merged cell under each heading that it goes over', async () => {
    const { words, lines } = mergedTable([40, 150, 230, 310], 700, [
      ['Mode', 0, 0],
      ['Volts \\(V\\)', 0, 1],
      ['Amps \\(A\\)', 0, 2],
      ['Idle', 1, 0],
      ['5', 1, 1],
      ['2', 1, 2],
      ['On', 2, 0],
      ['6', 2, 1],
      ['3', 2, 2],
      ['Peak', 3, 0],
      ['7', 3, 1],
      ['4', 3, 2],
      ['Low', 4, 0],
      ['5', 4, 1],
      ['1', 4, 2],
      ['Off', 5, 0],
      ['not measured', 5, 1, 1, 2],
    ])
    const values = valuesOf(only(await readTables(sheet(words, lines), { row: 'Off' })))
    expect(values.map(short)).toEqual([
      'Off | Volts (V) | not measured',
      'Off | Amps (A) | not measured',
    ])
    expect(values[0]?.headings).toEqual([['Volts (V)'], ['Amps (A)']])
  })

  it('gives the names that cite gives, and regions that cite takes', async () => {
    const file = powerReport()
    const values = valuesOf(only(await readTables(file)))
    for (const value of values.filter(({ text }) => /^\d{3}$/u.test(text) && text !== '500')) {
      const { found, citations } = await cite(file, { page: 1, region: value.region })
      expect([found, citations[0]?.regions[0]?.text]).toEqual(['yes', value.text])
      const { row, heading } = value
      const named = await cite(file, { row, heading })
      expect([named.found, named.reason]).toEqual([
        'yes',
        expect.stringContaining(`"${value.text}"`),
      ])
      expect(named.citations.map((one) => one.value?.value)).toEqual([value.number])
    }
  })

  it('keeps two tables with the same names apart', async () => {
    const [first, second] = [powerTable(), powerTable([['1', '2', '3']], 520)]
    const file = sheet(
      [['Table 1. Lamp A', 40, 710], ['Table 2. Lamp B', 40, 530], ...first.words, ...second.words],
      `${first.lines} ${second.lines}`,
    )
    const { tables } = await readTables(file, { row: ['Standby power', 'No load'] })
    expect(tables.map(({ title }) => title)).toEqual(['Table 1. Lamp A', 'Table 2. Lamp B'])
    expect(tables.map((table) => valuesOf(table)[0]?.text)).toEqual(['412', '1'])
  })

  it('keeps rows and columns with the same name', async () => {
    const { words, lines } = drawn([40, 140, 240, 340], 700, [
      ['Test', 'Value', 'Value'],
      ['Noise', '31', '32'],
      ['Noise', '33', '34'],
    ])
    const table = only(await readTables(sheet(words, lines), { row: 'Noise' }))
    expect(valuesOf(table).map(({ text, column }) => [text, column])).toEqual([
      ['31', 1],
      ['32', 2],
      ['33', 1],
      ['34', 2],
    ])
  })

  it('says that a value is crossed out', async () => {
    const { words, lines } = powerTable()
    // The value 512 stands at 296, 626.
    const file = sheet(words, `${lines} 1 w 294 629.5 m 315 629.5 l S`)
    const values = valuesOf(only(await readTables(file, { row: 'Half load' })))
    expect(values.find(({ text }) => text === '512')).toMatchObject({
      sure: false,
      notes: [expect.stringMatching(/crossed out|line/u)],
    })
  })

  it('reads a page that is turned', async () => {
    const plain = valuesOf(only(await readTables(powerReport())))
    const turned = only(await readTables(powerReport(undefined, '/Rotate 90')))
    expect(valuesOf(turned).map(short)).toEqual(plain.map(short))
    expect(turned.size.width).toBeGreaterThan(turned.size.height)
  })

  it('makes a table for each page, and says that headings are missing', async () => {
    const { tables } = await readTables(twoPages())
    expect(tables.map(({ page }) => page)).toEqual([1, 2])
    const [first, second] = tables
    expect(first?.notes.join(' ')).not.toMatch(/heading/u)
    expect(second?.notes.join(' ')).toMatch(/heading/u)
    expect(second && valuesOf(second).every(({ sure }) => !sure)).toBe(true)
  })

  it('reads names and values without headings as a list', async () => {
    const lines = ['Model: NX-200', 'Input voltage: 230 V', 'Weight: 4.2 kg', 'Colour: gray']
    const table = only(
      await readTables(sheet(lines.map((text, i) => [text, 72, 700 - 16 * i] as const))),
    )
    expect(table.kind).toBe('list')
    expect(valuesOf(table).map(({ row, text }) => [...row, text])).toEqual([
      ['Model:', 'NX-200'],
      ['Input voltage:', '230 V'],
      ['Weight:', '4.2 kg'],
      ['Colour:', 'gray'],
    ])
  })

  it('makes no table of running text and of a list of contents', async () => {
    const prose = [
      'The lamp was placed on a wooden table in the middle of the room and was',
      'switched on for 30 minutes before the first reading. The room had 23 degrees',
      'and the air was still. All readings were taken by the same person, who used',
      'the meter of section 4 and wrote the values down by hand after each of them.',
    ]
    const contents = [1, 2, 3, 4, 5].flatMap((i) => [
      [`${i}. Test of part ${i} ..............................`, 72, 500 - 16 * i] as const,
      [`${3 * i}`, 480, 500 - 16 * i] as const,
    ])
    const file = sheets([
      { words: prose.map((text, i) => [text, 72, 700 - 14 * i] as const), lines: '' },
      { words: contents, lines: '' },
    ])
    expect(await readTables(file)).toMatchObject({
      tables: [],
      pagesWithoutTables: [1, 2],
      notes: [expect.stringMatching(/No table was found/u)],
    })
  })

  it('stops at maxCells and says so', async () => {
    const { tables, notes } = await readTables(powerReport(), { maxCells: 8 })
    expect(tables.flatMap(valuesOf).length).toBeLessThanOrEqual(8)
    expect(notes.join(' ')).toMatch(/maxCells/u)
    await expect(readTables(powerReport(), { maxCells: 0 })).rejects.toThrow(/maxCells/u)
  })

  it('says when no row or heading fits', async () => {
    const { tables, notes } = await readTables(powerReport(), { row: 'Peak power' })
    expect(tables).toEqual([])
    expect(notes).toEqual(['No table has a value with the row "Peak power".'])
  })

  it('reads a PDF that is open already', async () => {
    const file = powerReport()
    const pages = await openPdfPages(file)
    expect(await readTables(pages, { page: 1 })).toEqual(await readTables(file, { page: 1 }))
    await expect(readTables(pages, { hiddenWords: 'replace' })).rejects.toThrow(/hiddenWords/u)
    await pages.close()
    await expect(readTables(pages)).rejects.toThrow(/This PDF is closed/u)
  })
})

describe('the decimal mark', () => {
  const report = (...numbers: readonly string[]) => {
    const rows = numbers.map((text, i) => [`Pump ${'ABCDE'[i]}`, 'Water', text])
    const { words, lines } = drawn([40, 180, 320, 460], 700, [['Name', 'Kind', 'Flow'], ...rows])
    return sheet([['Table 1. Flow of the pumps', 40, 710], ...words], lines)
  }
  const open = [expect.stringMatching(/^No number is given: /u)]

  it.each([
    [['3,188', '60.83'], 3188],
    [['3,188', '12,5'], 3.188],
    [['1.234', '60.83'], 1.234],
    [['1.234', '1.234,5'], 1234],
    [['3,188', '1,234,567'], 3188],
    // Nothing says it, or the numbers disagree.
    [['3,188', '7'], undefined],
    [['1.234', '7'], undefined],
    [['3,188', '60.83', '12,5'], undefined],
    // "1,2" can be two footnotes.
    [['3,188', '1,2'], undefined],
  ] as const)('of the table reads the open numbers of %j as %j', async (numbers, number) => {
    const file = report(...numbers)
    const [value] = valuesOf(only(await readTables(file, { row: 'Pump A', heading: 'Flow' })))
    expect(value).toMatchObject({ text: numbers[0], notes: number === undefined ? open : [] })
    expect([value?.number, value?.sure]).toEqual([number, number !== undefined])
    // The other ways to ask for it give the same number, and so does the citation later.
    const { citations } = await cite(file, { row: 'Pump A', heading: 'Flow' })
    expect(citations.map((one) => one.value?.value)).toEqual([number])
    if (number !== undefined)
      expect(await openCitation(JSON.stringify(citations[0]), { file })).toMatchObject({
        same: 'yes',
      })
    const job = await checkedJob({
      values: {
        cell: { row: 'Pump A', heading: 'Flow', unit: '1' },
        each: { row: 'Pump A', each: 'value', unit: '1' },
      },
    })
    const { lines } = await answersOf({ name: 'a.pdf', host: browserInput(file) }, job, {})
    const answer = number ?? numbers[0]
    expect(lines.map((line) => line.value)).toEqual([answer, answer])
    expect(lines[1]?.state).toBe(number === undefined ? 'look' : 'yes')
  })

  it('of the page counts when the table shows none, and that of the table counts more', async () => {
    const table = (text: string, other: string) => {
      const { words, lines } = drawn([40, 180, 320, 460], 700, [
        ['Name', 'Kind', 'Flow'],
        ['Pump A', 'Water', text],
        ['Pump B', 'Oil', other],
      ])
      return (note: string) => sheet([['Table 1. Flow', 40, 710], ...words, [note, 40, 500]], lines)
    }
    const read = async (file: Uint8Array) =>
      valuesOf(only(await readTables(file, { row: 'Pump A', heading: 'Flow' })))[0]?.number
    const plain = table('3,188', '7')
    expect(await read(plain('The room had 23.5 degrees and the lamp 41.25 degrees.'))).toBe(3188)
    expect(await read(plain('Der Raum hatte 23,5 Grad und die Lampe 41,25 Grad.'))).toBe(3.188)
    // One number, or the number of a chapter, is too little.
    expect(await read(plain('See section 5.1 and table 5.2 for the room.'))).toBeUndefined()
    expect(await read(table('3,188', '12,5')('The rooms had 23.5 and 41.25 degrees.'))).toBe(3.188)
  })
})
