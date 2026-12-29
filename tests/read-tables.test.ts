import { describe, expect, it } from 'vitest'
import { cite, openCitation, readTables } from '../src/cite/node.ts'
import type { PageTable, TablesAnswer, TableValue } from '../src/cite/table-types.ts'
import { answersOf } from '../src/collect/file.ts'
import { checkedJob } from '../src/collect/job.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { browserInput } from '../src/view/browser-input.ts'
import { drawn, rowsOfWords, sheet, sheets } from './helpers/cite.ts'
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
  it('keeps parallel sets of row labels apart without inventing headings', async () => {
    const file = sheet(
      rowsOfWords([24, 140, 209, 290, 407, 476], 700, [
        ['Motor A1', '10', '20', 'Motor B1', '30', '40'],
        ['Motor A2', '11', '21', 'Motor B2', '31', '41'],
      ]),
    )
    const { tables } = await readTables(file)
    expect(tables.map((table) => valuesOf(table).map(short))).toEqual([
      ['Motor A1 |  | 10', 'Motor A1 |  | 20', 'Motor A2 |  | 11', 'Motor A2 |  | 21'],
      ['Motor B1 |  | 30', 'Motor B1 |  | 40', 'Motor B2 |  | 31', 'Motor B2 |  | 41'],
    ])
    expect(tables.flatMap(valuesOf).every((value) => !value.sure)).toBe(true)
  })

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
    const measured = values.filter(({ text }) => /^\d{3}$/u.test(text) && text !== '500')
    expect(measured).toHaveLength(11)
    // Every second one: all four rows, all three units and the limit.
    for (const value of measured.filter((_, i) => i % 2 === 0)) {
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

describe('a table whose rows have a background in turn', () => {
  const wide = (text: string) =>
    [...text].reduce((sum, sign) => sum + (/[.,]/u.test(sign) ? 2.78 : 5.56), 0)
  /** Values that end at `ends`, or stand in the middle of a column and the next one when one starts with "=". */
  const striped = (
    ends: readonly number[],
    rows: readonly (readonly [name: string, ...values: string[]])[],
  ) => {
    const fills = rows.flatMap((_, i) =>
      // A browser paints such a row in parts, whose seams stand between some of the cells only.
      i % 2
        ? [
            `40 ${674 - 20 * i} 110 20 re f`,
            `150 ${674 - 20 * i} 230 20 re f`,
            `380 ${674 - 20 * i} 120 20 re f`,
          ]
        : [],
    )
    const words = rows.flatMap(([name, ...values], i) => [
      [name, 50, 680 - 20 * i] as const,
      ...values.flatMap((text, j) => {
        const end = ends[j] ?? 0
        const plain = text.replace('=', '')
        const middle = (end - 44 + (ends[j + 1] ?? 0)) / 2
        const x = text.startsWith('=') ? middle - wide(plain) / 2 : end - wide(plain)
        return plain ? [[plain, x, 680 - 20 * i] as const] : []
      }),
    ])
    const heads = ['Sample 1', 'Sample 2', 'Sample 3', 'Limit'].map(
      (text, j) => [text, (ends[j] ?? 0) - (text === 'Limit' ? 21.7 : 44), 700] as const,
    )
    return sheet(
      [['Table 1. Results', 50, 725], ['Test', 50, 700], ...heads, ...words],
      `0.9 g ${fills.join(' ')} 0 g`,
    )
  }
  const ends = [210, 290, 370, 450]
  const read = async (...rows: Parameters<typeof striped>[1]) =>
    only(await readTables(striped(ends, rows))).rows.map(({ row, values }) => [
      row.join(' '),
      ...values.map(({ heading, text, number }) => [heading.join(' '), number ?? text]),
    ])
  const row = (name: string, ...numbers: readonly (number | '')[]) => [
    name,
    ...['Sample 1', 'Sample 2', 'Sample 3', 'Limit'].map((heading, i) => [heading, numbers[i]]),
  ]

  it('keeps an empty cell empty, and gives a value to its own column only', async () => {
    expect(
      await read(
        ['Leakage', '1.3', '1.52', '1.44', '74.40'],
        ['Current', '1.1', '', '1.40', '74.40'],
        ['Speed', '3970', '3985', '3901', '8952'],
        ['Noise', '1.7', '1.72', '', '74.40'],
        ['Gloss', '39.5', '', '39.1', '89.5'],
      ),
    ).toEqual([
      row('Leakage', 1.3, 1.52, 1.44, 74.4),
      row('Current', 1.1, '', 1.4, 74.4),
      row('Speed', 3970, 3985, 3901, 8952),
      row('Noise', 1.7, 1.72, '', 74.4),
      row('Gloss', 39.5, '', 39.1, 89.5),
    ])
  })

  it('gives a value in the middle of two columns to both of them', async () => {
    expect(
      await read(
        ['Leakage', '1.3', '1.52', '1.44', '74.40'],
        ['Current', '=1.1', '', '1.40', '74.40'],
        ['Speed', '3970', '3985', '3901', '8952'],
        ['Noise', '1.7', '=1.72', '', '74.40'],
        ['Gloss', '39.5', '39.2', '39.1', '89.5'],
      ),
    ).toEqual([
      row('Leakage', 1.3, 1.52, 1.44, 74.4),
      row('Current', 1.1, 1.1, 1.4, 74.4),
      row('Speed', 3970, 3985, 3901, 8952),
      row('Noise', 1.7, 1.72, 1.72, 74.4),
      row('Gloss', 39.5, 39.2, 39.1, 89.5),
    ])
  })

  /** Rows of small letters with their values at the left ends of the columns, or at an own place. */
  const small = (
    size: number,
    ends: readonly number[],
    rows: readonly (readonly (string | readonly [text: string, x: number])[])[],
    more: string,
  ) =>
    sheet(
      rows.flatMap((cells, i) =>
        cells.flatMap((cell, j) => {
          const [text, x] = typeof cell === 'string' ? [cell, ends[j] ?? 0] : cell
          return text ? [[text, x, 684 - 16 * i, size] as const] : []
        }),
      ),
      more,
    )
  const namesOf = (table: PageTable) =>
    table.rows.map(({ row, values }) =>
      [row, ...values.map(({ heading, text }) => `${heading.join(' ')}=${text}`)].join(' | '),
    )

  it('checks the gap between headings when most readings span two columns', async () => {
    const file = small(
      7.5,
      [54, 114, 158, 202, 246, 290],
      [
        ['Test', 'Sample 1', 'Sample 2', 'Sample 3', 'Sample 4', 'Limit'],
        ['Before storage'],
        ['Leakage', ['9.2', 136], ['3.6', 180], ['7.9', 268], ['6.7', 300]],
        ['Speed', ['4.31', 220], ['9.15', 264], ['9.88', 296]],
        ['Noise', ['710.92', 168], ['134.74', 256], ['774.20', 288]],
        ['Torque', ['8.40', 145], ['7.36', 233], ['7.99', 296]],
        ['After storage'],
        ['Leakage', ['895.3', 143], ['118.6', 216], ['390.0', 260], ['372.1', 292]],
        ['Speed', ['142.65', 124], ['672.62', 212], ['964.98', 256], ['543.29', 288]],
        ['Noise', ['2.2', 191], ['1.4', 268], ['5.1', 300]],
        ['Torque', ['5120', 144], ['8847', 218], ['6936', 262], ['6602', 294]],
      ],
      '0.9 g 48 647 280 16 re f 48 615 280 16 re f 48 583 280 16 re f 48 551 280 16 re f 48 519 280 16 re f 0 g 48 679 m 328 679 l S',
    )
    const table = only(await readTables(file))
    for (const text of ['8.40', '895.3', '5120']) {
      expect(valuesOf(table).filter((v) => v.text === text)).toMatchObject([
        { heading: ['Sample 1'], sure: false },
        { heading: ['Sample 2'], sure: false },
      ])
    }
  })

  it('keeps separate conditions in a shaded band when one reading is missing', async () => {
    const words = rowsOfWords([50, 160, 260, 350, 440], 700, [
      ['Test', 'Condition', 'Limit', 'X', 'Y'],
      ['Power', 'Low', '22', '17', '18'],
      ['', 'Middle', '', '15', '21'],
      ['Noise', 'Low', '15', '15', '11'],
      ['', 'Middle', '', '8', '13'],
      ['Width', 'Low', '78', '18', '82'],
      ['', 'Middle', '', '54', '63'],
      ['Error', 'Low', '44', '', '41'],
      ['', 'Middle', '', '26', '38'],
    ])
    const file = sheet(
      words.map(([s, x, y]) => [s, s === 'Middle' ? 135 : x, y]),
      '0.9 g 40 621 450 36 re f 40 549 450 36 re f 0 g 40 693 m 490 693 l S',
    )
    const rows = only(await readTables(file)).rows.slice(-2)
    expect(rows.map(({ row, values }) => [row, values.map((v) => v.text)])).toEqual([
      [
        ['Error', 'Low'],
        ['Low', '44', '', '41'],
      ],
      [
        ['Error', 'Middle'],
        ['Middle', '44', '26', '38'],
      ],
    ])
  })

  it('takes no value of a row for a heading, although it looks like a year', async () => {
    const file = small(
      7.8,
      [66, 130, 185, 240, 295, 350, 405],
      [
        ['Test', 'Sample 1', 'Sample 2', 'Sample 3', 'Sample 4', 'Sample 5', 'Limit'],
        ['Leakage', '1813', '2006', '1163', '', '', '7854'],
        ['Speed', '65.29', '14.74', '50.76', '66.79', '', '50.90'],
        ['Torque', '71.5', '', '', '69.5', '18.4', '95.0'],
      ],
      '0.9 g 56 647 382 16 re f 56 615 382 16 re f 0 g 1.1 w 56 680 m 438 680 l S',
    )
    const table = only(await readTables(file))
    expect(new Set(valuesOf(table).map(({ heading }) => heading.join(' ')))).toEqual(
      new Set(['Sample 1', 'Sample 2', 'Sample 3', 'Sample 4', 'Sample 5', 'Limit']),
    )
    const { found, citations } = await cite(file, { row: 'Speed', heading: 'Sample 2' })
    expect([found, ...citations.map(({ value }) => value?.value)]).toEqual(['yes', 14.74])
  })

  it('names a value by the heading right over it when a merged cell shifts the columns', async () => {
    const file = small(
      7.1,
      [63, 129.4, 174, 218.6, 263.4, 303.6],
      [
        [
          'Test',
          ['Sample 1', 122.8],
          ['Sample 2', 167.4],
          ['Sample 3', 212.3],
          ['Sample 4', 256.9],
          'Limit',
        ],
        ['Leakage', '884.3', '', '127.9', '746.0', '693.4'],
        ['Speed', '303.5', '228.2', '670.9', '631.6', '975.6'],
        // "318.60" and "4146" go over two columns.
        ['Noise', ['613.54', 127.3], ['700.41', 172.1], '', ['318.60', 239.1], ['865.44', 301.7]],
        ['Torque', '', ['4146', 152.6], '5079', '6562', '6081'],
        ['Gloss', ['829.69', 127.3], '', ['390.81', 216.8], ['207.07', 261.4], ['114.84', 301.7]],
      ],
      '0.9 g 56 663 275 16 re f 56 631 275 16 re f 56 599 275 16 re f 0 g',
    )
    for (const [heading, number] of [
      ['Sample 2', 228.2],
      ['Sample 3', 670.9],
      ['Sample 4', 631.6],
    ] as const) {
      const { found, citations } = await cite(file, { row: 'Speed', heading })
      expect([found, ...citations.map(({ value }) => value?.value)]).toEqual(['yes', number])
    }
    const speed =
      'Speed | Sample 1=303.5 | Sample 2=228.2 | Sample 3=670.9 | Sample 4=631.6 | Limit=975.6'
    expect(namesOf(only(await readTables(file, { row: 'Speed' })))).toEqual([speed])
  })
})

it('says what `cite` says about words that are covered or have the color of the page', async () => {
  const { words, lines } = drawn([40, 180, 320, 460], 700, [
    ['Name', 'Flow', 'Noise'],
    ['Pump A', '31.5', '40.1'],
    ['Pump B', '60.8', '42.7'],
  ])
  const text = (all: typeof words) =>
    all.map(([one, x, y]) => `BT /F 10 Tf 1 0 0 1 ${x} ${y} Tm (${one}) Tj ET`).join(' ')
  const isLate = ([one]: (typeof words)[number]) => one === '31.5' || one === 'Noise'
  // White boxes over "31.5" and "Noise".
  const file = sheet(
    words.filter((one) => !isLate(one)),
    `${lines} ${text(words.filter(isLate))} 1 g 185 664 24 11 re f 325 684 30 11 re f 0 g`,
  )
  const values = valuesOf(only(await readTables(file)))
  const doubtful: string[] = []
  for (const { row, heading, sure, notes } of values) {
    const { found } = await cite(file, { row, heading })
    expect([row, heading, sure]).toEqual([row, heading, found === 'yes'])
    if (!sure)
      doubtful.push(`${row.join()} ${heading.join()}: ${notes[0]?.split(' ', 3).join(' ')}`)
  }
  expect(doubtful).toEqual([
    'Pump A Flow: Look at "31.5".',
    'Pump A Noise: Check the heading.',
    'Pump B Noise: Check the heading.',
  ])
})

it('reads a page that is drawn in strips like the whole page', async () => {
  const { words, lines } = powerTable()
  const text = words.map(([one, x, y]) => `/F 10 Tf 1 0 0 1 ${x} ${y} Tm (${one}) Tj`).join(' ')
  const page = `0.9 g 40 660 430 40 re f 0 g 0 G ${lines} BT ${text} ET`
  const whole = await readTables(sheet([], page))
  expect(valuesOf(only(whole)).every(({ sure }) => sure)).toBe(true)
  // The gray box behind the headings has a seam in each of these places.
  const strips = [0, 157, 238.5, 361, 612].flatMap((right, i, all) =>
    i ? [`q ${all[i - 1]} 0 ${right - (all[i - 1] ?? 0)} 792 re W n ${page} Q`] : [],
  )
  expect(await readTables(sheet([], strips.join(' ')))).toEqual(whole)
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

it('reads a single row under the headings printed on its own page', async () => {
  const page = (heading: string, value: string) =>
    drawn([72, 172, 302, 442], 700, [
      ['Device', heading, 'Limit'],
      ['Alpha', value, '60'],
    ])
  const file = sheets([page('Power (W)', '12'), page('Noise (dB)', '22')])
  const { tables } = await readTables(file)
  expect(tables.map((t) => valuesOf(t).map(short))).toEqual([
    ['Alpha | Power (W) | 12', 'Alpha | Limit | 60'],
    ['Alpha | Noise (dB) | 22', 'Alpha | Limit | 60'],
  ])
})

it('keeps a note number with the heading it follows', async () => {
  const file = sheets([
    drawn([72, 172, 302, 442], 700, [
      ['Device', 'Power (W) NOTE 2', 'Limit'],
      ['Alpha', '12', '60'],
      ['Beta', '17', '40'],
    ]),
  ])
  const [value] = valuesOf(only(await readTables(file)))
  expect(value).toMatchObject({ heading: ['Power (W) NOTE 2'], text: '12', sure: false })
  expect(value?.notes.length).toBeGreaterThan(0)
})
