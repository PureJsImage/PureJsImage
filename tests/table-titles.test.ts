import { describe, expect, it } from 'vitest'
import { cite, readTables } from '../src/cite/node.ts'
import { drawn, line, sheet } from './helpers/cite.ts'

type Word = readonly [text: string, x: number, y: number]
type Row = readonly string[]

/** The width of digits, points and spaces in the font of the pages, which has 10 points. */
const wide = (text: string) =>
  [...text].reduce((sum, sign) => sum + (/[\d]/u.test(sign) ? 5.56 : 2.78), 0)

/** Rows of 20 points with numbers that end at `ends`. A row with one text names a group. */
const plainRows = (ends: readonly number[], top: number, rows: readonly Row[]) =>
  rows.flatMap(([name = '', ...values], i): Word[] => [
    [name, 50, top - 20 * i],
    ...values.map((text, j): Word => [text, (ends[j] ?? 0) - wide(text), top - 20 * i]),
  ])
/** A background behind some rows, and a line below each row. */
const shades = (rows: readonly number[], top: number, right: number) =>
  `0.88 g ${rows.map((i) => `40 ${top - 6 - 20 * i} ${right - 40} 20 re f`).join(' ')} 0 g`

/** Each value as "group > row | heading | text", with "?" behind one that is not sure. */
const read = async (file: Uint8Array) =>
  (await readTables(file)).tables.map(({ title, rows }) => ({
    title,
    values: rows.flatMap(({ group, row, values }) =>
      values.map(
        ({ heading, text, sure }) =>
          `${[...(group ? [group] : []), ...row].join(' > ')} | ${heading.join(' > ')} | ${text}${sure ? '' : ' ?'}`,
      ),
    ),
  }))
/** What cite says about a value: its group, its names, and whether it has a doubt. */
const cited = async (file: Uint8Array, find: string) => {
  const { citations } = await cite(file, { find, maxTokens: 64 })
  const [one] = citations
  const of = (role: string) =>
    one?.regions.filter((region) => region.role === role).map(({ text }) => text)
  const isSure = !one?.notes.some((note) => note.includes('not sure'))
  return { group: of('context'), row: of('label'), heading: of('heading'), isSure }
}

describe('a title', () => {
  it('ends a table, also without a number', async () => {
    const first = [
      ['Harbor', '7.81', '12.4'],
      ['Canal', '7.62', '13.9'],
      ['River', '7.44', '11.2'],
    ]
    const second = [['Inland sites'], ['Lake', '8.15', '16.3'], ['Spring', '6.93', '9.8']]
    const heads = (y: number, a: string, b: string): Word[] => [
      ['Site', 50, y],
      [a, 150, y],
      [b, 230, y],
    ]
    const file = sheet(
      [
        ...heads(700, 'Acidity', 'Warmth'),
        ...plainRows([180, 260], 680, first),
        ['Results of the second year', 50, 612],
        ...heads(592, 'Oxygen', 'Depth'),
        ...plainRows([180, 260], 572, second),
      ],
      `${shades([0, 2], 680, 280)} ${shades([1], 572, 280)}`,
    )
    const [upper, lower, ...others] = await read(file)
    expect(others).toEqual([])
    expect(upper?.values).toContain('River | Acidity | 7.44')
    expect(lower?.title).toBe('Results of the second year')
    expect(lower?.values.map((value) => value.replace(' ?', ''))).toEqual([
      'Inland sites > Lake | Oxygen | 8.15',
      'Inland sites > Lake | Depth | 16.3',
      'Inland sites > Spring | Oxygen | 6.93',
      'Inland sites > Spring | Depth | 9.8',
    ])
    expect(await cited(file, '16.3')).toMatchObject({ row: ['Lake'], heading: ['Depth'] })
  })

  it('can have the number of a section before it', async () => {
    const x = [40, 150, 230, 310, 390]
    const heads = ['Item', 'Least', 'Most', 'Unit']
    const first = drawn(x, 720, [
      heads,
      ['Input', '6.1', '12.4', 'V'],
      ['Output', '4.5', '5.5', 'V'],
    ])
    const second = drawn(x, 580, [
      heads,
      ['Speed', '3.5', '4.8', 'm'],
      ['Range', '1.2', '9.9', 'm'],
    ])
    const file = sheet(
      [
        ...first.words,
        ...second.words,
        ['5.2', 80, 590, 13],
        ['Values of the second part', 120, 590, 13],
      ],
      `${first.lines} ${second.lines}`,
    )
    const tables = await read(file)
    expect(tables.map(({ title }) => title)).toEqual([undefined, '5.2 Values of the second part'])
    // Nothing but the title parts the headings from a column of words.
    expect(tables[1]?.values).toEqual([
      'Speed | Least | 3.5',
      'Speed | Most | 4.8',
      'Speed | Unit | m ?',
      'Range | Least | 1.2',
      'Range | Most | 9.9',
      'Range | Unit | m ?',
    ])
  })
})

describe('a cell over all columns', () => {
  const x = [40, 130, 220, 310, 400]
  const body = (bar: string) => [
    ['Part', 'Width', 'Depth', 'Height'],
    ['Shelf', '48.2', '22.0', '4.4'],
    [bar, '', '', ''],
    ['Drawer', '47.9', '31.0', '8.8'],
    ['Panel', '48.1', '0.3', '13.2'],
  ]
  /** The lines between the columns stop at the row of the bar. */
  const withBar = (rows: readonly Row[], at: number, words: readonly Word[]) => {
    const { words: all, lines } = drawn(x, 700, rows)
    const [top, bottom] = [700 - 20 * at, 680 - 20 * at]
    const open = lines
      .split(' S')
      .filter((one) => !/^ ?(130|220|310) \S+ m \1 /u.test(one))
      .join(' S')
    const sides = [130, 220, 310].flatMap((column) => [
      ...(at ? [line(column, top, column, 700)] : []),
      line(column, 700 - 20 * rows.length, column, bottom),
    ])
    return sheet([...all, ...words], `${open} ${sides.join(' ')}`)
  }

  it('names the rows below it when it stands in the middle', async () => {
    // The gaps between these words are as wide as between two cells.
    const bar: Word[] = [
      ['19 inch', 120, 646],
      ['UNITS', 180, 646],
      ['WITH OWN SUPPLY', 240, 646],
    ]
    const file = withBar(body(''), 2, bar)
    const [table] = await read(file)
    expect(table?.values).toEqual([
      'Shelf | Width | 48.2',
      'Shelf | Depth | 22.0',
      'Shelf | Height | 4.4',
      '19 inch UNITS WITH OWN SUPPLY > Drawer | Width | 47.9',
      '19 inch UNITS WITH OWN SUPPLY > Drawer | Depth | 31.0',
      '19 inch UNITS WITH OWN SUPPLY > Drawer | Height | 8.8',
      '19 inch UNITS WITH OWN SUPPLY > Panel | Width | 48.1',
      '19 inch UNITS WITH OWN SUPPLY > Panel | Depth | 0.3',
      '19 inch UNITS WITH OWN SUPPLY > Panel | Height | 13.2',
    ])
    expect(await cited(file, '31.0')).toMatchObject({
      group: ['19 inch UNITS WITH OWN SUPPLY'],
      row: ['Drawer'],
      heading: ['Depth'],
      isSure: true,
    })
  })

  it('names the table when it stands at the top', async () => {
    const bar: Word[] = [
      ['Summary of', 110, 686],
      ['YC16', 290, 686],
    ]
    const rows = [
      ['', '', '', ''],
      ['Part', 'Width', 'Depth', 'Height'],
      ['Shelf', '48.2', '22.0', '4.4'],
      ['Drawer', '47.9', '31.0', '8.8'],
    ]
    const file = withBar(rows, 0, bar)
    const [table, ...others] = await read(file)
    expect([table?.title, others]).toEqual(['Summary of YC16', []])
    expect(table?.values).toEqual([
      'Shelf | Width | 48.2',
      'Shelf | Depth | 22.0',
      'Shelf | Height | 4.4',
      'Drawer | Width | 47.9',
      'Drawer | Depth | 31.0',
      'Drawer | Height | 8.8',
    ])
    expect(await cited(file, '4.4')).toMatchObject({
      row: ['Shelf'],
      heading: ['Height'],
      isSure: true,
    })
  })
})

describe('headings', () => {
  it('keeps the last line of a high heading, with other headings beside its middle', async () => {
    const file = sheet(
      [
        ['Table 1. Readings of all sites', 50, 730],
        ['Noise at 5', 190, 712],
        ['m', 190, 700],
        ['Site', 50, 706],
        ['Depth', 130, 706],
        ['Width', 270, 706],
        ...plainRows([155, 214, 295], 680, [
          ['Sea sites'],
          ['Lake', '4.8', '61.5', '16.2'],
          ['River', '2.6', '58.2', '14.7'],
          ['Canal', '3.1', '66.9', '15.3'],
        ]),
      ],
      shades([1, 3], 680, 320),
    )
    const [table] = await read(file)
    expect(table?.values.map((value) => value.replace(' ?', ''))).toEqual([
      'Sea sites > Lake | Depth | 4.8',
      'Sea sites > Lake | Noise at 5 m | 61.5',
      'Sea sites > Lake | Width | 16.2',
      'Sea sites > River | Depth | 2.6',
      'Sea sites > River | Noise at 5 m | 58.2',
      'Sea sites > River | Width | 14.7',
      'Sea sites > Canal | Depth | 3.1',
      'Sea sites > Canal | Noise at 5 m | 66.9',
      'Sea sites > Canal | Width | 15.3',
    ])
  })

  it('of two columns stay apart when one crosses the line between them, and both get a note', async () => {
    const { words, lines } = drawn([40, 110, 150, 230, 310], 700, [
      ['Site', '', '', 'Depth'],
      ['Lake', '14.2', '7.9', '4.8'],
      ['River', '12.6', '7.1', '2.6'],
      ['Canal', '15.0', '7.4', '3.1'],
    ])
    // "Temperature" is wider than its column, and "Acidity" stands right behind it.
    const file = sheet([...words, ['Temperature', 113, 686], ['Acidity', 168, 686]], lines)
    const [table] = await read(file)
    expect(table?.values.slice(0, 3)).toEqual([
      'Lake | Temperature | 14.2 ?',
      'Lake | Acidity | 7.9 ?',
      'Lake | Depth | 4.8',
    ])
    expect(await cited(file, '7.1')).toMatchObject({ heading: ['Acidity'], isSure: false })
  })
})

describe('the names of rows', () => {
  const heads: Word[] = [
    ['Table 1. Readings of all sites', 50, 730],
    ['Site', 50, 700],
    ['Acidity', 120, 700],
    ['Depth', 190, 700],
    ['Warmth', 260, 700],
  ]
  const ends = [150, 220, 290]

  it('parts a name from a value that stands close behind it', async () => {
    const rows = [
      ['Lake', '7.4', '4.8', '16.1'],
      ['Old harbor', '7.9', '2.6', '15.2'],
      ['River', '7.1', '3.1', '14.9'],
      ['Canal', '7.7', '1.9', '15.8'],
    ]
    // "Old harbor" ends at 98.4, and the value starts 5 points behind it.
    const near = plainRows([116.3, 220, 290], 680, rows)
    const file = sheet(
      [...heads.filter(([text]) => text !== 'Acidity'), ['pH', 103, 700], ...near],
      shades([1, 3], 680, 310),
    )
    const [table] = await read(file)
    expect(table?.values.map((value) => value.replace(' ?', '')).slice(3, 6)).toEqual([
      'Old harbor | pH | 7.9',
      'Old harbor | Depth | 2.6',
      'Old harbor | Warmth | 15.2',
    ])
  })

  it('never tells two groups apart by a value, and is not sure of equal names', async () => {
    const rows = [
      ['Lake', '7.4', '4.8', '16.1'],
      ['River', '7.1', '3.1', '14.9'],
      ['Canal', '7.7', '1.9', '15.8'],
    ]
    const again = rows.map(([name = '', ...values]) => [name, ...values.map((text) => `1${text}`)])
    const file = sheet(
      [...heads, ...plainRows(ends, 680, [...rows, ...again])],
      shades([1, 3, 5], 680, 310),
    )
    const [table] = await read(file)
    expect(table?.values).toHaveLength(18)
    expect(table?.values.every((value) => /^(?:Lake|River|Canal) \| .* \?$/u.test(value))).toBe(
      true,
    )
  })
})

describe('a heading', () => {
  it('that starts like a caption stays a heading', async () => {
    const { words, lines } = drawn([40, 160, 280, 400], 700, [
      ['Exhibits', 'Long', 'Short'],
      ['Photos', '12', '15'],
      ['Reports', '18', '11'],
    ])
    const [table] = await read(sheet(words, lines))
    expect(table?.title).toBeUndefined()
    expect(table?.values.map((value) => value.replace(' ?', ''))).toEqual([
      'Photos | Long | 12',
      'Photos | Short | 15',
      'Reports | Long | 18',
      'Reports | Short | 11',
    ])
  })
})

describe('no table', () => {
  it('is made of a drawing with words between its lines', async () => {
    // The front of a device: five modules with the names of their connectors.
    const modules = [40, 130, 220, 310, 400].flatMap((x, i): Word[] => [
      ...(i === 2
        ? []
        : ([
            ['DL', x + 8, 660],
            ['FB', x + 8, 620],
            ['UL', x + 8, 580],
          ] satisfies Word[])),
      ['SERVER', x + 40, 540],
    ])
    const lamps = [260, 260, 290, 240, 275, 250, 285, 240].map(
      (x, i): Word => [`${8 - i}`, x, [648, 632, 607, 594, 565, 551, 525, 510][i] ?? 0],
    )
    const lines = [
      ...[40, 130, 220, 310, 400, 490].map((x) => line(x, 500, x, 700)),
      ...[700, 500].map((y) => line(40, y, 490, y)),
    ]
    const answer = await readTables(sheet([...modules, ...lamps], lines.join(' ')))
    expect([answer.tables, answer.pagesWithoutTables]).toEqual([[], [1]])
  })

  it('is sure when a caption says that it is a figure', async () => {
    const { words, lines } = drawn([40, 140, 240, 340], 700, [
      ['Mode', 'Depth', 'Width'],
      ['Main', '4.8', '16.2'],
      ['Back', '2.6', '14.7'],
    ])
    const [table] = await read(
      sheet([...words, ['Figure 3. The buttons of the screen', 60, 622]], lines),
    )
    expect(table?.values.map((value) => value.endsWith(' ?'))).toEqual([true, true, true, true])
    const [other] = await read(
      sheet([...words, ['Table 3. The size of the parts', 60, 622]], lines),
    )
    expect(other?.values.some((value) => value.endsWith(' ?'))).toBe(false)
  })

  it('is lost when each line of a list starts with a mark close to its name', async () => {
    const items = [
      ['Weight', '62 kg'],
      ['Height', '178 mm'],
      ['Supply', '48 V'],
      ['Users', '12'],
    ]
    const words = items.flatMap(([name, value], i): Word[] => [
      ['\\225', 60, 700 - 14 * i],
      [`${name}: ${value}`, 68.5, 700 - 14 * i],
    ])
    const [list] = await read(sheet(words))
    expect(list?.values.map((value) => value.replace(/ \?$/u, ''))).toEqual(
      items.map(([name, value]) => `\u2022 ${name}: |  | ${value}`),
    )
  })
})

describe('the values of a list', () => {
  it('have a note when their words go on', async () => {
    const lines: Word[] = [
      ['Model: NX-20', 60, 700],
      ['Rating: 12 V', 60, 686],
      // A sign that the file draws as a picture stands before these words.
      ['1.5 A', 123, 686],
      ['Lock: Select a kind of safety from the', 60, 672],
      ['list of the device.', 70, 660],
      ['Users: View all users.', 60, 646],
    ]
    const { tables } = await readTables(sheet(lines))
    const values = tables.flatMap(({ rows }) => rows.flatMap((row) => row.values))
    expect(values.map(({ text, sure, notes }) => [text, sure, notes])).toEqual([
      ['NX-20', true, []],
      ['12 V', false, ['More words stand right behind the value. Look at the page.']],
      [
        'Select a kind of safety from the',
        false,
        ['The value can go on in the next line. Look at the page.'],
      ],
      ['View all users.', true, []],
    ])
  })
})
