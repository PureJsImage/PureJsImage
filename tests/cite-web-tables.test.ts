import { describe, expect, it } from 'vitest'
import { cite } from '../src/cite/index.ts'
import { line, rowsOfWords as rows, sheet, type Written } from './helpers/cite.ts'

/** The names of the row and of the column that `cite` gives for a value. */
async function namesOf(file: Uint8Array, find: string) {
  const answer = await cite(file, { find })
  const texts = (role: string) =>
    answer.citations[0]?.regions.flatMap((one) => (one.role === role ? [one.text] : []))
  return [texts('label'), texts('heading')]
}
/** Words that end at a place. Digits of Helvetica are 0.556 of their size wide. */
const endingAt = (right: number, y: number, digits: string): Written => [
  digits,
  right - 5.56 * digits.length,
  y,
]

describe('tables as web pages and word processors print them', () => {
  it('reads wide headings that start at the left of their columns', async () => {
    const x = [72, 170, 290, 370, 500]
    const file = sheet([
      ...rows([72, 170, 370], 700, [['', 'After repair', 'Summer']]),
      ...rows(x, 682, [
        ['Place', 'Nitrate (mg/L)', 'Depth', 'Output power (W)', 'Cost'],
        ['Well A', '12', '31', '41', '51'],
        ['Well B', '13', '32', '42', '52'],
      ]),
    ])
    expect(await namesOf(file, '12')).toEqual([['Well A'], ['After repair', 'Nitrate (mg/L)']])
    expect(await namesOf(file, '31')).toEqual([['Well A'], ['After repair', 'Depth']])
    expect(await namesOf(file, '42')).toEqual([['Well B'], ['Summer', 'Output power (W)']])
    expect(await namesOf(file, '52')).toEqual([['Well B'], ['Summer', 'Cost']])
  })

  it('joins two lines of a heading that comes again beside a short one', async () => {
    const x = [72, 200, 280, 360, 440]
    const file = sheet([
      ...rows([72, 226, 386], 700, [['', 'Summer', 'Winter']]),
      ...[228, 388].map((right): Written => ['Limit', right - 21, 684]),
      ...rows([72, 208, 280, 368, 440], 672, [['Place', '(m)', 'Mean', '(m)', 'Mean']]),
      ...rows(x, 654, [
        ['Well A', '1.21', '1.31', '1.41', '1.51'],
        ['Well B', '1.22', '1.32', '1.42', '1.52'],
        ['Well C', '1.23', '1.33', '1.43', '1.53'],
        ['Well D', '1.24', '1.34', '1.44', '1.54'],
      ]),
    ])
    expect(await namesOf(file, '1.21')).toEqual([['Well A'], ['Summer', 'Limit (m)']])
    expect(await namesOf(file, '1.32')).toEqual([['Well B'], ['Summer', 'Mean']])
    expect(await namesOf(file, '1.51')).toEqual([['Well A'], ['Winter', 'Mean']])
  })

  it('does not take the foot of a page for a row', async () => {
    const file = sheet([
      ...rows([60, 120, 220, 400], 700, [
        ['Version', 'Date', 'Notes', 'Checked by'],
        ['0.1', '1 May 2018', 'First words of', 'Ada Hall'],
        ['', '', 'this version', ''],
        ['0.2', '2 May 2018', 'More words of', 'Ada Hall'],
        ['', '', 'this version', ''],
        ['0.3', '3 May 2018', 'Last words', 'Ada Hall'],
      ]),
      ...rows([40, 420], 60, [['www.example.com', 'Copyright 2019']]),
    ])
    expect((await namesOf(file, '2019'))[0]).toEqual([])
  })

  it('gives each wide heading its share of the headings that come again', async () => {
    const heads = rows([200, 280, 360, 440], 682, [['Flow', 'Depth', 'Flow', 'Depth']])
    const values = [664, 646].flatMap((y, i) =>
      [228, 306, 382, 466].map((right, j) => endingAt(right, y, `${i + 1}${j}`)),
    )
    const names = rows([72], 682, [['Place'], ['Well A'], ['Well B']])
    // The wide headings end where their last columns end.
    const file = sheet([['Winter', 276, 694], ['Summer', 430, 694], ...heads, ...names, ...values])
    const wide = ['Winter', 'Winter', 'Summer', 'Summer']
    for (const [i, inner] of ['Flow', 'Depth', 'Flow', 'Depth'].entries())
      expect(await namesOf(file, `1${i}`)).toEqual([['Well A'], [wide[i], inner]])
  })

  it('keeps the name of a group in one piece when it ends over the values', async () => {
    const file = sheet([
      ...rows([72, 130, 200], 700, [
        ['Place', 'Cost', 'Depth'],
        ['Reserve sites'],
        ['Well A', '12', '31'],
        ['Well B', '13', '32'],
        ['Primary sites'],
        ['Well A', '14', '33'],
      ]),
    ])
    expect(await namesOf(file, '14')).toEqual([['Well A'], ['Cost']])
    expect(await namesOf(file, '31')).toEqual([['Well A'], ['Depth']])
  })

  it('finds the headings above a group whose first name has two lines', async () => {
    const file = sheet(
      [
        ...rows([72, 200, 280], 700, [['Place', 'Cost', 'Depth'], ['Reserve sites']]),
        ['Upper', 72, 664],
        ['weir', 72, 653],
        ['12', 200, 658.5],
        ['31', 280, 658.5],
        ...rows([72, 200, 280], 632, [
          ['Well B', '13', '32'],
          ['Well C', '14', '33'],
        ]),
      ],
      [691, 400].map((y) => line(66, y, 330, y)).join(' '),
    )
    expect(await namesOf(file, '31')).toEqual([['Upper weir'], ['Depth']])
  })

  it('takes no footnote below the table for the name of its last rows', async () => {
    const file = sheet([
      ...rows([72, 200, 280], 700, [
        ['Test', 'Load', 'Unit 1'],
        ['', 'No load', '12'],
        ['', 'Full load', '13'],
        ['', 'No load', '14'],
        ['', 'Full load', '15'],
      ]),
      ['Power (W)', 72, 673],
      ['Noise (dBA)', 72, 637],
      ['1 Measured with the short cable.', 72, 604],
    ])
    expect(await namesOf(file, '15')).toEqual([['Noise (dBA)', 'Full load'], ['Unit 1']])
  })

  it('reads a list of facts whose values have different forms', async () => {
    const lists = [
      [
        ['Applicant', 'Blue Fan Ltd'],
        ['Rated voltage', '115 V'],
        ['Date of test', '9 May 2025'],
      ],
      [
        ['Rated voltage', '230 V'],
        ['Model', 'BF 17'],
        ['Date of test', '12/01/2024'],
      ],
    ]
    for (const list of lists) {
      const file = sheet(rows([72, 200], 700, list))
      for (const [row = '', value = ''] of list) {
        const answer = await cite(file, { row })
        const place = answer.citations[0]?.regions.find(({ role }) => role === 'place')
        expect([answer.found, place?.text]).toEqual(['yes', value])
        expect(await namesOf(file, value)).toEqual([[row], []])
      }
    }
  })
})
