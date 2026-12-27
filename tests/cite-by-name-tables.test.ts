import { describe, expect, it } from 'vitest'
import { cite } from '../src/cite/index.ts'
import type { CiteAnswer } from '../src/cite/types.ts'
import { drawn, line, rowsOfWords as rows, sheet, type Written } from './helpers/cite.ts'

const texts = (answer: CiteAnswer) =>
  answer.citations.map(({ regions }) => regions.find(({ role }) => role === 'place')?.text ?? '')
const headingsOf = (answer: CiteAnswer) =>
  answer.citations[0]?.regions.flatMap(({ role, text }) => (role === 'heading' ? [text] : []))

describe('names that come again in a table', () => {
  const groups = sheet([
    ...rows([72, 200, 300], 700, [
      ['Pump', 'Flow (L/s)', 'Depth (m)'],
      ['North wells'],
      ['Old pump', '12.5', ''],
      ['New pump', '14.1', '31'],
      ['South wells'],
      ['Old pump', '16.7', '42'],
      ['New pump', '11.9', '38'],
    ]),
  ])

  it('says that another row with this name has an empty cell', async () => {
    const answer = await cite(groups, { row: 'Old pump', heading: 'Depth' })
    expect(answer.found).toBe('unclear')
    expect(texts(answer)).toEqual(['', '42'])
    expect(answer.reason).toContain('an empty cell in the row "Old pump"')
    const known = await cite(groups, { row: ['South wells', 'Old pump'], heading: 'Depth' })
    expect([known.found, ...texts(known)]).toEqual(['yes', '42'])
  })

  it('says that a row or a column with this name has no value at all', async () => {
    for (const cells of [
      [
        ['Pump', 'Depth', 'Depth'],
        ['Old pump', '42', ''],
      ],
      [
        ['Pump', 'Depth'],
        ['Old pump', '42'],
        ['Old pump', ''],
      ],
    ]) {
      const table = sheet(rows([72, 200, 300], 700, cells), line(66, 694, 360, 694))
      const answer = await cite(table, { row: 'Old pump', heading: 'Depth' })
      expect([answer.found, ...texts(answer)]).toEqual(['unclear', '42', ''])
      expect(answer.reason).toContain('and an empty cell in the row "Old pump" under "Depth"')
    }
  })

  it('takes two columns with this name for equal, also when only one has a wide heading', async () => {
    const words = [
      ...rows([72, 200, 300, 400], 700, [
        ['', '', 'Summer', ''],
        ['Pump', 'Flow', 'Depth', 'Flow'],
        ['Old pump', '12.5', '31', '15.2'],
        ['New pump', '14.1', '42', '16.8'],
      ]),
    ]
    // A line below "Summer" runs over two columns.
    const table = sheet(words, line(296, 696, 440, 696))
    const answer = await cite(table, { row: 'New pump', heading: 'Flow' })
    expect([answer.found, ...texts(answer)]).toEqual(['unclear', '14.1', '16.8'])
  })
})

describe('a value that holds for several rows', () => {
  const x = [72, 200, 280, 340]
  const heads = rows(x, 700, [['Test', 'Load', 'Unit 1', 'Limit']])
  const loads = rows(x, 682, [
    ['', 'No load', '1.5'],
    ['', 'Full load', '2.5'],
    ['', 'No load', '61'],
    ['', 'Half load', '64'],
    ['', 'Full load', '69'],
  ])
  const words: readonly Written[] = [
    ...heads,
    ...loads,
    ['Power (W)', 72, 673],
    ['1', 118, 677, 7],
    ['2.2', 340, 673],
    ['Noise (dBA)', 72, 628],
    ['65', 340, 628],
  ]

  it('gives the value in the middle of the group with all of its rows', async () => {
    const file = sheet(words)
    for (const [row, text, notes] of [
      [
        ['Power (W)', 'Full load'],
        '2.2',
        ['This cell goes over 2 rows: "No load" and "Full load".'],
      ],
      [
        ['Noise', 'No load'],
        '65',
        ['This cell goes over 3 rows: "No load", "Half load" and "Full load".'],
      ],
    ] as const) {
      const answer = await cite(file, { row, heading: 'Limit' })
      expect([answer.found, ...texts(answer)]).toEqual(['yes', text])
      expect(answer.citations[0]?.notes.filter((note) => note.includes('goes over'))).toEqual(notes)
    }
    // The values beside the limits keep their own heading.
    expect(headingsOf(await cite(file, { find: '69' }))).toEqual(['Unit 1'])
  })

  it('leaves open whether a value in a row of the group holds for the others', async () => {
    // Only one group has a limit, and it stands in the row of a load.
    const limits: readonly Written[] = [
      ['Power (W)', 72, 673],
      ['Noise (dBA)', 72, 628],
      ['65', 340, 628],
    ]
    const file = sheet([...heads, ...loads, ...limits])
    const answer = await cite(file, { row: ['Noise (dBA)', 'Full load'], heading: 'Limit' })
    expect([answer.found, ...texts(answer)]).toEqual(['unclear', '65'])
    expect(answer.reason).toContain('it can hold for all rows of it')
  })

  it('takes lines that end before the column as a sign too', async () => {
    const wide = [691, 655, 601].map((y) => line(66, y, 380, y))
    const short = [673, 637, 619].map((y) => line(194, y, 330, y))
    const file = sheet(words, [...wide, ...short].join(' '))
    const answer = await cite(file, { row: ['Noise (dBA)', 'Full load'], heading: 'Limit' })
    expect([answer.found, ...texts(answer)]).toEqual(['yes', '65'])
  })
})

it('finds a name with and without the number of its footnote', async () => {
  // Helvetica: "Mean depth" is 51.7 points wide, and "Lake inlet" 42.8.
  const file = sheet([
    ...rows([72, 220, 360], 700, [
      ['Place', 'Mean depth', 'Width'],
      ['Lake inlet', '12.5', '31'],
      ['Old mill', '13.5', '32'],
    ]),
    ['1', 272.4, 704, 6.5],
    ['2', 115.4, 686, 6.5],
    ['1 Taken in the first week of the year.', 72, 620],
  ])
  const headings = ['Mean depth', 'Mean depth\u00b9', 'Mean depth 1']
  for (const heading of headings)
    for (const row of ['Lake inlet', 'Lake inlet\u00b2', 'Lake inlet 2']) {
      const { found, citations } = await cite(file, { row, heading })
      expect([found, citations[0]?.regions[0]?.text], `${row}, ${heading}`).toEqual(['yes', '12.5'])
    }
  expect((await cite(file, { row: 'Lake inlet', heading: 'Mean depth 3' })).found).toBe('no')
})

it('calls no cell empty that has a value beside the middle of its column', async () => {
  const { words, lines } = drawn([40, 160, 240], 700, [
    ['Limits', 'Value (W)'],
    ['Highest power', '30'],
  ])
  const { citations } = await cite(sheet(words, lines), { row: 'Highest power', heading: 'Value' })
  expect(citations[0]?.regions[0]?.text).toBe('30')
  expect(citations[0]?.notes.join(' ')).toContain('no name that is certain')
})
