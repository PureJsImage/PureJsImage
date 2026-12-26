import { describe, expect, it } from 'vitest'
import { type CiteOptions, cite } from '../src/cite/node.ts'
import { sheet, type Written } from './helpers/cite.ts'

/** The names that a citation gives for a value: the row, the headings, and the notes about names. */
async function named(file: Uint8Array, value: string, more: CiteOptions = {}) {
  const {
    citations: [first],
  } = await cite(file, { find: value, ...more })
  const texts = (role: string) =>
    first?.regions.filter((part) => part.role === role).map(({ text }) => text) ?? []
  return {
    row: texts('label'),
    headings: texts('heading'),
    // Only the notes about names. Others are about the font or the number.
    notes: first?.notes.filter((note) => !/omits the font|^No number/u.test(note)) ?? ['not found'],
  }
}
const sure = (row: string[], headings: string[]) => ({ row, headings, notes: [] })
/** The same names with a note that gives this reason. */
const unsure = (row: string[], headings: string[], reason: string) => ({
  row,
  headings,
  notes: [
    expect.stringMatching(
      new RegExp(`^The names for this row and column are not sure: .*${reason}.*Look at the page`),
    ),
  ],
})
const noLines = 'no lines are drawn around its cells'

const line = (x: number, y: number, right: number, top: number) => `${x} ${y} m ${right} ${top} l S`
/** Cells with lines around them. An empty text gives an empty cell. */
function drawn(x: readonly number[], top: number, cells: readonly (readonly string[])[]) {
  const [left = 0, right = 0] = [x[0], x.at(-1)]
  const bottom = top - 20 * cells.length
  return {
    words: cells.flatMap((row, i) =>
      row.flatMap((text, j): Written[] =>
        text ? [[text, (x[j] ?? 0) + 6, top - 14 - 20 * i]] : [],
      ),
    ),
    lines: [
      ...[...cells, []].map((_, i) => line(left, top - 20 * i, right, top - 20 * i)),
      ...x.map((at) => line(at, bottom, at, top)),
    ].join(' '),
  }
}
/** Cells without lines, with `step` points between the rows. */
const rows = (
  top: number,
  x: readonly number[],
  cells: readonly (readonly string[])[],
  step = 20,
): Written[] =>
  cells.flatMap((row, i) =>
    row.flatMap((text, j): Written[] => (text ? [[text, x[j] ?? 0, top - step * i]] : [])),
  )

describe('rows with more than one name', () => {
  it('gives the code of a part behind its name', async () => {
    const { words, lines } = drawn([60, 180, 300, 400, 500], 700, [
      ['Part', 'Order number', 'Weight', 'Price'],
      ['Lamp holder', 'LH-2040', '41.5', '7.20'],
      ['Wall bracket', 'WB-118', '63.0', '9.85'],
      ['Cover plate', 'CP-77', '12.4', '3.10'],
    ])
    expect(await named(sheet(words, lines), '9.85')).toEqual(
      sure(['Wall bracket', 'WB-118'], ['Price']),
    )
  })

  it('gives the sign beside a name too', async () => {
    const { words, lines } = drawn([60, 200, 300, 400, 500], 700, [
      ['Property', 'Remarks', 'Least', 'Most'],
      ['Supply', 'Usp', '3.1', '5.2'],
      ['Current', 'Isp', '20.5', '38.5'],
      ['Mode of work', '', '6.1', '12.2'],
      ['Rate', 'fr', '1.5', '3.3'],
      ['Pause', '4 seconds after each start', '0.7', '0.9'],
      ['Width', '10 to 30', '1.1', '2.6'],
    ])
    const { row, headings } = await named(sheet(words, lines), '38.5')
    expect([row, headings]).toEqual([['Current', 'Isp'], ['Most']])
  })

  it('gives the next cell when the first name stands in several rows', async () => {
    const { words, lines } = drawn([60, 160, 260, 360], 700, [
      ['Pressure', 'Speed', 'Flow'],
      ['7.0', '20', '311'],
      ['7.0', '30', '342'],
      ['8.5', '20', '377'],
      ['8.5', '30', '398'],
    ])
    const { row, headings } = await named(sheet(words, lines), '342')
    expect([row, headings]).toEqual([['7.0', '30'], ['Flow']])
  })

  it('gives the codes, dates and times beside a name', async () => {
    const { words, lines } = drawn([60, 160, 300, 400, 480, 560], 700, [
      ['Well', 'Number', 'Date', 'Time', 'Depth'],
      ['North pit', '475445117194001', '7/6/2005', '11:50', '41.5'],
      ['South pit', '475424117210301', '6/22/2006', '16:05', '42.6'],
      ['Old mill', '475703117152401', '6/25/2008', '11:30', '43.7'],
    ])
    expect((await named(sheet(words, lines), '42.6')).row).toEqual([
      'South pit',
      '475424117210301',
      '6/22/2006',
      '16:05',
    ])
  })

  it('says that the cell beside a name can name the row too', async () => {
    const { words, lines } = drawn([60, 180, 260, 360, 460], 700, [
      ['Lake', 'Lake number', 'Depth', 'Area'],
      ['North lake', '1', '0.95', '61.9'],
      ['South lake', '2', '0.78', '18.6'],
      ['Mill pond', '5', '2.23', '10.1'],
      ['Long lake', '7', '1.75', '49.9'],
    ])
    const reason = 'the cell beside the name can name the row too'
    expect(await named(sheet(words, lines), '2.23')).toEqual(
      unsure(['Mill pond'], ['Depth'], reason),
    )
  })

  it('does not take the value beside a name for a part of the name', async () => {
    const words = rows(
      700,
      [60, 180, 370],
      [
        ['Part', 'First year', 'Second year'],
        ['Door seal', 'About 1520 sheets of thick paper', 'About 1810 sheets of thick paper'],
        ['Glass lid', 'About 2630 sheets of thick paper', 'About 2920 sheets of thick paper'],
        ['Main shaft', 'About 3740 sheets of plain paper', 'About 3030 sheets of plain paper'],
        ['Power cord', 'About 4850 sheets of plain paper', 'About 4140 sheets of plain paper'],
      ],
    )
    expect(await named(sheet(words), '2920')).toEqual(
      unsure(['Glass lid'], [], 'no heading was found'),
    )
  })

  it('gives the name of several rows that a value belongs to', async () => {
    // Each range and each value stands for three steps, apart from the single one in the middle.
    const steps = ['710', '745', '780', '1010', '1720', '1845', '1970']
    const wide = [700, 640, 620, 560]
    const lines = [
      ...[700, 720].map((y) => line(60, y, 420, y)),
      ...steps.map((_, i) => line(60, 680 - 20 * i, 160, 680 - 20 * i)),
      ...wide.map((y) => line(160, y, 420, y)),
      ...[60, 160, 280, 420].map((x) => line(x, 560, x, 720)),
    ].join(' ')
    const words: Written[] = [
      ...rows(706, [66, 166, 286], [['Step', 'Range', 'Level']]),
      ...steps.map((text, i): Written => [text, 66, 686 - 20 * i]),
      ...rows(686, [166, 286], [['704 to 787', '9.4 at 217 Hz']]),
      ...rows(626, [166, 286], [['990 to 1030', '28.6 at 18 Hz']]),
      ...rows(606, [166, 286], [['1700 to 1990', '31.7 at 217 Hz']]),
    ]
    const { row, headings } = await named(sheet(words, lines), '28.6')
    expect([row, headings]).toEqual([['1010', '990 to 1030'], ['Level']])
  })

  it('gives no name when the numbers go on from row to row', async () => {
    const days = Array.from({ length: 28 }, (_, i) => `${i + 1}`)
    const weeks = [0, 7, 14, 21].map((from) => days.slice(from, from + 7))
    const { words, lines } = drawn([60, 120, 180, 240, 300, 360, 420, 480], 700, [
      ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      ...weeks,
    ])
    const { row, headings } = await named(sheet(words, lines), '17')
    expect([row, headings]).toEqual([[], ['Wed']])
  })
})

describe('headings', () => {
  it('takes numbers beside the names as headings', async () => {
    const { words, lines } = drawn([60, 160, 220, 280, 340], 700, [
      ['Run', '1', '2', '3'],
      ['Left arm', '4.41', '4.52', '4.63'],
      ['Right arm', '5.14', '5.25', '5.36'],
    ])
    expect(await named(sheet(words, lines), '5.25')).toEqual(sure(['Right arm'], ['2']))
  })

  it('finds the half of a table with the same headings twice', async () => {
    const { words, lines } = drawn([60, 140, 240, 320, 420], 700, [
      ['Channel', 'Frequency', 'Channel', 'Frequency'],
      ['A 1', '911.5', 'B 1', '921.5'],
      ['A 2', '912.5', 'B 2', '922.5'],
      ['A 3', '913.5', 'B 3', '923.5'],
    ])
    const { row, headings } = await named(sheet(words, lines), '922.5')
    expect([row, headings]).toEqual([['B 2'], ['Frequency']])
  })

  it('ends the headings at the first row, also when that has more words than the others', async () => {
    const words = rows(
      700,
      [60, 180, 370],
      [
        ['Part', 'Load', 'Yield'],
        ['Door seal', 'About 1520 sheets of thick paper', 'About 1810 sheets of thick paper'],
        ['Glass lid', '26.3 kg', '29.2 kg'],
        ['Main shaft', '37.4 kg', '30.3 kg'],
        ['Power cord', '48.5 kg', '41.4 kg'],
      ],
    )
    const { row, headings } = await named(sheet(words), '30.3')
    expect([row, headings]).toEqual([['Main shaft'], ['Yield']])
  })

  it('keeps a heading whole that a line under it ties to two columns', async () => {
    const words: Written[] = [
      ['First year', 232, 716],
      ['Second year', 388, 716],
      ...rows(
        700,
        [60, 200, 280, 360, 440],
        [
          ['Part', 'Load', 'Gain', 'Load', 'Gain'],
          ['Door seal', '41.5 to 41.9', '61.5 to 61.9', '71.5 to 71.9', '81.5 to 81.9'],
          ['Glass lid', '42.6 to 42.9', '62.6 to 62.9', '72.6 to 72.9', '82.6 to 82.9'],
          ['Main shaft', '43.7 to 43.9', '63.7 to 63.9', '73.7 to 73.9', '83.7 to 83.9'],
        ],
      ),
    ]
    const lines = [line(200, 712, 340, 712), line(360, 712, 500, 712)].join(' ')
    expect(await named(sheet(words, lines), '82.6')).toEqual(
      unsure(['Glass lid'], ['Second year', 'Gain'], noLines),
    )
  })

  it('reads a table that has lines between its rows only', async () => {
    const words: Written[] = [
      ...rows(702, [66, 240], [['Kind', 'Service life']]),
      ...rows(682, [66, 240], [['Small drum', 'About 1500 sheets of plain paper']]),
      // The name stands beside the middle of two lines.
      ['Large drum', 66, 656],
      ['About 3200 sheets or 6400 sheets of', 240, 662],
      ['plain paper', 240, 650],
      ...rows(630, [66, 240], [['Spare drum', 'About 9000 sheets of plain paper']]),
    ]
    const lines = [716, 696, 676, 644, 624].map((y) => line(60, y, 500, y)).join(' ')
    const file = sheet(words, `0.85 g 60 696 440 20 re f 0 g ${lines}`)
    expect(await named(file, '6400')).toEqual(sure(['Large drum'], ['Service life']))
  })

  it('says that names are not sure when several rows of words stand between two lines', async () => {
    const cells = [
      ['Kind', 'Service life'],
      ['Small drum', 'About 1500 sheets of plain paper'],
      ['Large drum', 'About 3200 sheets of plain paper'],
      ['Spare drum', 'About 9000 sheets of plain paper'],
    ]
    const lines = [716, 696, 636].map((y) => line(60, y, 500, y)).join(' ')
    const file = sheet(rows(702, [66, 240], cells), lines)
    const { row, headings, notes } = await named(file, '3200')
    expect(row.join(' ')).toContain('Large drum')
    expect(headings).toEqual(['Service life'])
    expect(notes[0]).toContain(noLines)
  })

  it('leaves out the text below the last line of a table', async () => {
    const cells = [
      ['Site', 'Depth', 'Yield'],
      ['North pit', '14.2', '3.61'],
      ['South pit', '15.8', '4.72'],
    ]
    const lines = [716, 696, 656].map((y) => line(60, y, 420, y)).join(' ')
    const words: Written[] = [
      ...rows(702, [66, 200, 320], cells),
      ['Counted again in the second year.', 66, 646],
    ]
    expect(await named(sheet(words, lines), '4.72')).toEqual(
      unsure(['South pit'], ['Yield'], noLines),
    )
  })

  it('does not take the first line of a list of names and values for headings', async () => {
    const list = rows(
      700,
      [60, 220],
      [
        ['Trade name', 'Fern One'],
        ['Colors', 'Green, gray and white'],
        ['Total weight', 'About 620 g'],
        ['Working range', '-40 C to 85 C, not in the rain'],
        ['Protection', 'Dust and splashes'],
        ['Radio', 'Two bands, 13.5 MHz and 434 MHz'],
      ],
    )
    expect(await named(sheet(list), '85')).toEqual(sure(['Working range'], []))
    expect(await named(sheet(list), '434')).toEqual(sure(['Radio'], []))
  })

  it('takes no line with a bullet for a heading', async () => {
    const words = rows(
      700,
      [60, 160, 260],
      [
        ['Item', '\\225 Keep it dry', '\\225 Do not open'],
        ['Seal', '311.5', '312.5'],
        ['Lid', '321.5', '322.5'],
      ],
    )
    expect(await named(sheet(words), '322.5')).toEqual(unsure(['Lid'], [], 'no heading was found'))
  })
})

it('says when names can stand beside a line that is in no table', async () => {
  // The names stand on the right of their column, and each answer has a line of its own.
  const words: Written[] = [
    ['Door seal', 72, 700],
    ['Glass lid', 72, 676],
    ['Main shaft', 72, 652],
    [
      'It was changed after 1520 days, because the old one had become too hard for the cold.',
      190,
      700,
    ],
    [
      'It was cleaned twice, and it was found to be good for a further 2630 days of work here.',
      190,
      676,
    ],
    [
      'It was not touched, and nobody saw a need for it during all of the 3740 days of work.',
      190,
      652,
    ],
  ]
  expect((await named(sheet(words), '2630')).notes).toEqual([
    'Names can stand beside this line, so a name can be missing. Look at the page.',
  ])
})

it('gives no name for the raised number of a footnote', async () => {
  const words: Written[] = [
    ...rows(
      700,
      [60, 240, 400],
      [
        ['Bird', 'Change', 'Count'],
        ['Gray owl', 'Fewer nests', '41.5'],
        ['Red kite', 'No change', '42.6'],
        ['Barn owl', 'Fewer nests', '43.7'],
      ],
    ),
    ['11', 64, 615, 6],
    ['Miller and others.', 71, 612],
    ['13', 244, 615, 6],
    ['Baker and others.', 251, 612],
    ['12', 64, 595, 6],
    ['Smith and others.', 71, 592],
    ['14', 244, 595, 6],
    ['Potter and others.', 251, 592],
  ]
  expect(await named(sheet(words), '13')).toEqual(sure([], []))
  // The words beside the name are taken for a part of it, so the answer has to say that it is not sure.
  expect(await named(sheet(words), '43.7')).toEqual(
    unsure(['Barn owl', 'Fewer nests'], ['Count'], noLines),
  )
})

describe('the note about names', () => {
  const sizes = (names: readonly string[]) =>
    drawn([60, 160, 260, 360], 700, [
      ['Size', 'Force', 'Time'],
      ...names.map((name, i) => [name, `${41 + i}.5`, `${7 + i}.2`]),
    ])
  const title: Written = ['Table 4. Force and time of each size.', 60, 716]

  it('comes with two small doubts and not with one', async () => {
    const named25 = sizes(['10', '25', '40'])
    const words = sizes(['Small', 'Medium', 'Large'])
    // Without a title, or with a number as the name of the row.
    expect(await named(sheet(words.words, words.lines), '42.5')).toEqual(
      sure(['Medium'], ['Force']),
    )
    expect(await named(sheet([title, ...named25.words], named25.lines), '42.5')).toEqual(
      sure(['25'], ['Force']),
    )
    // Both.
    expect(await named(sheet(named25.words, named25.lines), '42.5')).toEqual(
      unsure(['25'], ['Force'], 'the table has no title, the name of the row is a number'),
    )
  })

  it('comes with one strong doubt', async () => {
    const { words } = sizes(['Small', 'Medium', 'Large'])
    expect(await named(sheet([title, ...words]), '42.5')).toEqual(
      unsure(['Medium'], ['Force'], noLines),
    )
  })

  it('comes when the words beside a value are too many for a name', async () => {
    const text = 'the pump runs for some time before each count and then stops again'
    const lines = [line(60, 700, 560, 700), line(60, 680, 560, 680), line(60, 580, 560, 580)]
    const file = sheet(
      [
        title,
        ['Step', 66, 686],
        ['Flow', 466, 686],
        ...[0, 1, 2, 3, 4, 5].map((i): Written => [text, 66, 664 - 14 * i]),
        ['72.5', 466, 636],
      ],
      [...lines, ...[60, 460, 560].map((x) => line(x, 580, x, 700))].join(' '),
    )
    expect(await named(file, '72.5')).toEqual(
      unsure([], ['Flow'], 'the words beside the value are not taken for its name'),
    )
  })

  it('trusts lines between the rows for the row, but not for wide headings above it', async () => {
    const x = [60, 200, 280, 360]
    const cells = [
      ['Part', 'Gain', 'Loss', 'Level'],
      ['Fan', '11.5', '12.5', '13.5'],
      ['Pump', '21.5', '22.5', '23.5'],
      ['Relay', '31.5', '32.5', '33.5'],
      ['Lamp', '41.5', '42.5', '43.5'],
      ['Valve', '51.5', '52.5', '53.5'],
    ]
    const lines = [1, 2, 3, 4, 5, 6].map((i) => line(56, 694 - 20 * i, 420, 694 - 20 * i)).join(' ')
    const table = rows(680, x, cells)
    const near: Written = ['Table 4. Force and time of each size.', 60, 700]
    expect(await named(sheet([near, ...table], lines), '22.5')).toEqual(sure(['Pump'], ['Loss']))
    // "Indoor" can stand for the column beside it too.
    const wide: Written[] = [title, ['Indoor', 200, 694], ...table]
    const { headings, notes } = await named(sheet(wide, lines), '22.5')
    expect(headings).toEqual(['Loss'])
    expect(notes[0]).toContain('more words stand right above the headings')
  })
})

describe('lists', () => {
  const contents = rows(
    700,
    [60, 90, 420],
    [
      ['1.', 'Before you start', '3'],
      ['2.', 'Setting up', '7'],
      ['2.1', 'Placing the speaker near a wall and', ''],
      ['', 'away from other radio sources', '11'],
      ['2.2', 'Connecting', '14'],
      ['3.', 'Care', '21'],
      ['4.', 'Problems', '26'],
      ['5.', 'Service', '29'],
    ],
    14,
  )

  it('gives an entry of a list of contents with its number', async () => {
    expect(await named(sheet(contents), '26')).toEqual(sure(['4.', 'Problems'], []))
  })

  it('gives both lines of an entry', async () => {
    const { row, headings } = await named(sheet(contents), '11')
    expect(row.join(' ')).toBe(
      '2.1 Placing the speaker near a wall and away from other radio sources',
    )
    expect(headings).toEqual([])
  })

  it('gives no name for a page number that stands before its entry', async () => {
    const words = rows(
      700,
      [60, 90],
      [
        ['14', 'Screen'],
        ['18', 'Camera'],
        ['23', 'Alarm and clock'],
        ['31', 'Files'],
        ['36', 'Weather'],
        ['44', 'Settings'],
      ],
      16,
    )
    expect(await named(sheet(words), '23')).toEqual(sure([], []))
  })

  it('gives an entry of an index and the word that it belongs to', async () => {
    const entries: readonly (readonly [string, number])[] = [
      ['pairing 12, 15', 60],
      ['paper', 60],
      ['loading 33', 80],
      ['kinds of 35, 38', 80],
      ['removing stuck sheets 41', 80],
      ['parts 9', 60],
      ['power', 60],
      ['cord 17', 80],
      ['saving 52', 80],
      ['printing on both sides 27', 60],
    ]
    const words = entries.map(([text, x], i): Written => [text, x, 680 - 14 * i])
    const file = sheet([['P', 60, 704, 16], ...words])
    expect((await named(file, '38')).row).toEqual(['paper', 'kinds of'])
    expect((await named(file, '27')).row).toEqual(['printing on both sides'])
  })

  it('says that the words before a colon can be a name', async () => {
    const list: Written[] = [
      ['Desk: 555 0100', 72, 700],
      ['Night desk: 555 0142', 72, 684],
      ['Fax: 555 0177', 72, 668],
      ['Room: 4', 72, 652],
    ]
    const { row, notes } = await named(sheet(list), '555 0142')
    expect(row).toEqual([])
    expect(notes[0]).toContain('a name can be missing')
    const sentence: Written[] = [['Note: all 217 seats were taken that evening.', 72, 700]]
    expect((await named(sheet(sentence), '217')).row).toEqual([])
  })
})

it('reads the drawn lines of a page that does not fit into memory at once', async () => {
  // Without its lines nothing tells that both depths belong to one site.
  const words: Written[] = [
    ...rows(746, [66, 186], [['Site', 'Depth']]),
    ...rows(726, [66, 186], [['North pit', '14.25 m']]),
    ['15.85 m', 186, 712],
    ...rows(686, [66, 186], [['South pit', '16.45 m']]),
  ]
  const lines = [
    ...[760, 740, 700, 680].map((y) => line(60, y, 300, y)),
    ...[60, 180, 300].map((x) => line(x, 680, x, 760)),
  ].join(' ')
  const strokes = Array.from({ length: 24_000 }, (_, i) => {
    const [x, y] = [30 + 5 * (i % 110), 20 + 3 * Math.floor(i / 110)]
    return `${x} ${y} m ${x + 3} ${y + 2} l S`
  })
  const file = sheet(words, `${lines} 0.2 w ${strokes.join(' ')} 1 w`)
  const limits = { maxWorkingBytes: 11_000_000 }
  expect(await named(file, '15.85', { limits })).toEqual(sure(['North pit'], ['Depth']))
})
