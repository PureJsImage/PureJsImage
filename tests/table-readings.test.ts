import { describe, expect, it } from 'vitest'
import { cite, readTables } from '../src/cite/node.ts'
import { rulesOf } from '../src/cite/rules.ts'
import type { PageTable } from '../src/cite/table-types.ts'
import type { CiteAnswer } from '../src/cite/types.ts'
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
  it('stays above its table when only a wide heading and upward headings are near', async () => {
    // The headings of the last two tables would stand in the high empty rows.
    const tables = [
      { top: 720, high: 0 },
      { top: 580, high: 0 },
      { top: 440, high: 60 },
      { top: 240, high: 60 },
    ]
    const words = tables.flatMap(({ top, high }, i): Written[] => [
      [`Table ${i + 1}. Test ${i + 1} of the fans`, 72, top + 6],
      ['All fans of the first year', 72, top - 13],
      ...(high ? [] : rowsOfWords([72, 182, 292], top - 31, [['Mode', 'Power', 'Noise']])),
      ...rowsOfWords([72, 182, 292], top - 49 - high, [
        ['Low', `4${i}`, '1.5'],
        ['Mid', `5${i}`, '2.5'],
        ['High', `6${i}`, '3.5'],
      ]),
    ])
    const lines = tables.flatMap(({ top, high }) =>
      [0, 18, 36 + high, 90 + high].map((y) => line(66, top - y, 372, top - y)),
    )
    const titles = (await read(sheet(words, lines.join(' ')))).map(({ title }) => title)
    expect(titles.slice(0, 2)).toEqual([
      'Table 1. Test 1 of the fans',
      'Table 2. Test 2 of the fans',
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

const headingsOf = ({ citations: [first] }: CiteAnswer) =>
  first?.regions.flatMap(({ role, text }) => (role === 'heading' ? [text] : []))

describe('a text right below the last line of a small table', () => {
  const x = [72, 104, 124, 206, 238, 258, 380]
  const cells = [
    ['Wire', 'Pin', 'Use', 'Wire', 'Pin', 'Use'],
    ['Yellow', 'A-1', 'Buzzer', '', 'B-6', '** Port 1 (send)'],
    ['Orange', 'A-2', 'Green lamp', '', 'B-5', '** Port 1 (get)'],
    ['Black', 'A-3', 'Ground', 'Violet', 'B-4', '*** Open output'],
    ['Drain', 'A-4', '* Shield', 'Green', 'B-3', 'Data 0'],
    ['Brown', 'A-5', 'Red lamp', '', 'B-2', '** Port 2 (send)'],
    ['Blue', 'A-6', 'Hold', '', 'B-1', '** Port 2 (get)'],
  ]
  /** Rows nearly as high as their words. The lines between the columns are shorter in some of them. */
  const high = [8.4, 8.4, 7.3, 7.3, 7.3, 8.4, 7.3]
  const tops = [700]
  for (const one of high) tops.push((tops.at(-1) ?? 0) - one)
  const end = tops.at(-1) ?? 0
  /** White headings on blue. */
  const small = (
    below: readonly (readonly (readonly [text: string, x: number])[])[],
    look: 'cells' | 'plain heads' | 'rows',
  ) => {
    const words = cells.flatMap((row, i): Written[] =>
      row.flatMap((text, j): Written[] =>
        text && i ? [[text, (x[j] ?? 0) + 3, (tops[i + 1] ?? 0) + 1.8, 5.5]] : [],
      ),
    )
    const heads = (cells[0] ?? [])
      .map(
        (text, j) =>
          `BT /F 5.5 Tf 1 0 0 1 ${(x[j] ?? 0) + 3} ${(tops[1] ?? 0) + 2} Tm (${text}) Tj ET`,
      )
      .join(' ')
    const lines = [
      ...tops.slice(1).map((y) => line(72, y, 380, y)),
      ...(look === 'rows' ? [] : x.map((at) => line(at, end, at, tops[1] ?? 0))),
    ].join(' ')
    const white = (look === 'cells' ? x : [])
      .slice(1, -1)
      .map((at) => line(at, tops[1] ?? 0, at, 700))
      .join(' ')
    const text = below.flatMap((row, i) =>
      row.map(([one, left]): Written => [one, left, end - 8.5 - 6.4 * i, 6]),
    )
    return sheet(
      [...words, ...text],
      `0.1 0.3 0.6 RG 0.1 0.3 0.6 rg 72 ${tops[1]} 308 8.4 re f 1.2 w ${lines} 1 G ${white} 1 g ${heads} 0 g`,
    )
  }
  const sentence = 'See the part about the second board for all of these pins.'
  it.each<[string, (readonly [string, number])[][]]>([
    ['one sentence', [[[sentence, 71]]]],
    [
      'three lines',
      [
        [['The shield can go back to the supply when a second one is used.', 71]],
        [
          ['Two ports need', 71],
          ['the second board, which is not in this box.', 124],
        ],
        [
          ['Tamper', 71],
          ['output', 104],
        ],
      ],
    ],
    [
      'three marks',
      [
        [
          ['*', 71],
          ['The shield can go back to the supply when a second one is used', 90],
        ],
        [
          ['**', 71],
          ['Needs the second board [ send, receive, power ]', 90],
        ],
        [
          ['***', 71],
          ['Tamper output', 90],
        ],
        [[sentence, 71]],
      ],
    ],
  ])('leaves the last row alone: %s', async (_, below) => {
    for (const look of ['cells', 'plain heads', 'rows'] as const) {
      const tables = await read(small(below, look))
      const values = tables.flatMap(({ rows }) => rows.flatMap((row) => row.values))
      const last = values.filter(({ text }) => text === 'Hold' || text === '** Port 2 (get)')
      expect(last.map(({ heading }) => heading)).toEqual([['Use'], ['Use']])
      const heads = new Set(values.flatMap(({ heading }) => heading))
      expect(
        cells
          .slice(1)
          .flat()
          .filter((text) => text && heads.has(text)),
      ).toEqual([])
      // "Green" is the wire of another pin. Without lines between the columns nothing shows that.
      const isWrong = tables.some(({ rows }) =>
        rows.some(
          ({ row, values }) =>
            row.includes('Green') && row.includes('B-1') && values.some(({ sure }) => sure),
        ),
      )
      if (look !== 'rows') expect(isWrong).toBe(false)
    }
  })
  it('gives no heading of the table to a mark below it', async () => {
    const marks = small(
      [
        [
          ['*', 71],
          ['Tamper output', 90],
        ],
      ],
      'rows',
    )
    expect(headingsOf(await cite(marks, { find: 'Tamper output' }))).toEqual([])
  })
  it('gives the heading to a last row without a line below it', async () => {
    const words = rowsOfWords([72, 172, 272], 700, [
      ['Mode', 'Power', 'Flow'],
      ['Off', '12', '0.5'],
      ['Low', '45', '1.5'],
      ['High', '82', '2.5'],
      ['Peak', '97', '3.5'],
    ])
    const lines = [0, 1, 2, 3, 4].map((i) => line(66, 712 - 18 * i, 372, 712 - 18 * i)).join(' ')
    expect(headingsOf(await cite(sheet(words, lines), { find: '3.5' }))).toEqual(['Flow'])
  })
})

it('reads a colored row with a cell at each column as headings, also above rows of words', async () => {
  const words = [
    ...rowsOfWords([78, 188, 298], 686, [
      ['Low', 'fan', 'warm air'],
      ['High', 'pump', 'cold air'],
    ]),
    ...rowsOfWords([72, 100], 644, [['*', 'Clean the filter each month']]),
  ]
  const table = drawn([72, 182, 292, 402], 700, [[], ['', '', ''], ['', '', '']])
  const heads = [
    ['Mode', 78],
    ['Part', 188],
    ['Result', 298],
  ]
    .map(([text, left]) => `BT /F 10 Tf 1 0 0 1 ${left} 705 Tm (${text}) Tj ET`)
    .join(' ')
  const [first] = await read(
    sheet(words, `0.1 0.3 0.6 rg 72 700 330 18 re f 1 g ${heads} 0 g ${table.lines}`),
  )
  expect(
    first?.rows.map(({ values }) => values.map(({ heading, text }) => [...heading, text])),
  ).toEqual([
    [
      ['Part', 'fan'],
      ['Result', 'warm air'],
    ],
    [
      ['Part', 'pump'],
      ['Result', 'cold air'],
    ],
  ])
})

it('keeps short faint lines at every offset after a blank stretch', () => {
  const width = 78
  const height = 66
  for (let from = 0; from <= 50; from++) {
    const data = new Uint8Array(width * height).fill(255)
    data.fill(250, 3 * width + from, 3 * width + from + 28)
    for (let y = from; y < from + 16; y++) data[y * width + 60] = 250
    expect(rulesOf({ width, height, data }, [], 5)).toEqual({
      across: [{ at: 3.5, from, to: from + 28 }],
      down: [{ at: 60.5, from, to: from + 16 }],
    })
  }
})

it('takes a short stroke for a column line only when it goes from one row line to the next', () => {
  const [width, height] = [200, 60]
  const data = new Uint8Array(width * height).fill(255)
  const draw = (x: number, y: number, wide: number, high: number) => {
    for (let row = y; row < y + high; row++) data.fill(0, row * width + x, row * width + x + wide)
  }
  // A column line through the lower of two rows, and a letter in the higher one.
  for (const y of [20, 33, 43]) draw(10, y, 180, 2)
  draw(100, 33, 1, 12)
  draw(150, 24, 1, 7)
  const word = { text: 'Fan', x: 12, y: 49, width: 14, height: 8, turn: 0, line: 0 } as const
  const { across, down } = rulesOf({ width, height, data }, [word], 40)
  expect(across.map(({ at }) => Math.round(at))).toEqual([21, 34, 44])
  expect(down.map(({ at }) => Math.round(at))).toEqual([101])
})

it('takes no name from above for a cell with a picture that has a border', async () => {
  const table = drawn([72, 172, 282, 402], 700, [
    ['Display', 'Meaning', 'What to do'],
    ['', 'The lamp is on', 'Wait for the end'],
    ['', 'The lamp is off', 'Call the service'],
  ])
  const pictures = [664, 644].map((y) => `102 ${y - 1} 34 15 re S 110 ${y + 3} 12 6 re f`).join(' ')
  const [first] = await read(sheet(table.words, `${table.lines} ${pictures}`))
  expect(first?.rows.slice(-2).map(({ row }) => row)).toEqual([
    ['The lamp is on'],
    ['The lamp is off'],
  ])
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
  it.each([
    'Frequency (MHz)',
    // "Taajuus" is the Finnish word. The unit says the same.
    'Taajuus (MHz)',
  ])('name the row when they are the settings of a test: %s', async (setting) => {
    const [table] = await read(
      one(
        ['Mode', setting, 'Power (W)'],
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

describe('names of values', () => {
  const named = async (file: Uint8Array, find: string) =>
    (await cite(file, { find, maxTokens: 64 })).reason

  it('come from the high cell beside many rows, and not from its first rows', async () => {
    const sizes = [
      'A : 36.5 x 46.6',
      'B : 68.3 x 33.9',
      'C : 80.8 x 41',
      'D : 81.0 x 39.5',
      'E : 97.1',
    ]
    const lines = [line(72, 700, 420, 700), line(72, 600, 420, 600), line(72, 560, 420, 560)]
    for (const at of [680, 660, 640, 620, 580]) lines.push(line(200, at, 420, at))
    for (const at of [72, 200, 420]) lines.push(line(at, 560, at, 700))
    const file = sheet(
      [
        ['Size (mm)', 90, 646],
        ['Weight', 90, 576],
        ...sizes.map((text, i): Written => [text, 206, 686 - 20 * i]),
        ['A : 17.3g', 206, 586],
        ['B : 28.0g', 206, 566],
      ],
      lines.join(' '),
    )
    const [table] = await read(file)
    expect(rowsOf(table)?.filter((row) => row.startsWith('Size'))).toHaveLength(5)
    for (const find of ['46.6', '39.5', '97.1'])
      expect(await named(file, find)).toBe(`"${find}" stands on page 1 in the row "Size (mm)".`)
  })

  it('come from the row and the heading, where "n =" stands in each column', async () => {
    const file = one(
      ['Season', 'Spring', 'Summer', 'Fall'],
      ['Mean', '4.71', '4.58', '4.53'],
      ['Responses, n', 'n = 59', 'n = 48', 'n = 15'],
    )
    expect(await named(file, '59')).toContain('in the row "Responses, n" under "Spring"')
  })

  it('come from no first row above a row of headings that comes again', async () => {
    const file = one(
      ['CH', '1', '2', '3'],
      ['Frequency', '2412', '2417', '2422'],
      ['CH', '36', '38', '40'],
      ['Frequency', '5180', '5190', '5200'],
    )
    expect(await named(file, '2417')).toContain('in the row "Frequency" under "2"')
    expect(await named(file, '38')).toBe('"38" stands on page 1 in the row "CH".')
    const below = await cite(file, { find: '5190', maxTokens: 64 })
    expect(below.reason).not.toContain('under')
    expect(JSON.stringify(below)).toContain('no heading was found')
  })
})

describe('a name in the middle of a high cell', () => {
  it('keeps the group of its rows', async () => {
    const lines = [700, 680, 660, 620, 600, 560].map((at) => line(72, at, 490, at))
    for (const at of [640, 580]) lines.push(line(182, at, 420, at))
    for (const at of [72, 490]) lines.push(line(at, 560, at, 700))
    for (const at of [182, 292, 420])
      lines.push(line(at, 680, at, 700), line(at, 620, at, 660), line(at, 560, at, 600))
    const file = sheet(
      [
        ['Test', 78, 686],
        ['State', 188, 686],
        ['Pump A', 298, 686],
        ['Unit', 430, 686],
        ['Before storage', 78, 666],
        ['Idle', 188, 646],
        ['70.3', 298, 646],
        ['Pressure', 78, 636],
        ['bar', 430, 636],
        ['Half speed', 188, 626],
        ['37.1', 298, 626],
        ['After storage', 78, 606],
        ['Idle', 188, 586],
        ['52', 298, 586],
        ['Noise', 78, 576],
        ['dB', 430, 576],
        ['Half speed', 188, 566],
        ['71', 298, 566],
      ],
      `0.8 g 72 680 418 20 re f 0 g ${lines.join(' ')}`,
    )
    expect((await read(file)).flatMap((table) => rowsOf(table) ?? [])).toEqual([
      'Before storage / Pressure > Idle: 70.3 bar',
      'Before storage / Pressure > Half speed: 37.1 bar',
      'After storage / Noise > Idle: 52 dB',
      'After storage / Noise > Half speed: 71 dB',
    ])
  })
})

describe('a title at the end of the page', () => {
  it('leaves the table above it its own title', async () => {
    const file = page(
      [
        {
          top: 640,
          rows: [
            ['Mode', 'Mass'],
            ['Low', '45'],
            ['High', '82'],
          ],
        },
      ],
      [
        ['Order:', 78, 690],
        ['R-86', 188, 690],
        ['Place:', 78, 676],
        ['Porto', 188, 676],
        ['Table 1. Mass in kg', 72, 648],
        ['The limits below are those of the buyer in all of the tables.', 72, 562],
        ['Table 2. Current in mA', 72, 545],
      ],
    )
    const tables = (await read(file)).filter(({ kind }) => kind === 'table')
    expect(tables.map(({ title }) => title)).toEqual(['Table 1. Mass in kg'])
  })
})
