import { describe, expect, it } from 'vitest'
import { cite as citeInBrowser } from '../src/cite/index.ts'
import {
  type Citation,
  type CiteAnswer,
  checkCitation,
  cite,
  openCitation,
} from '../src/cite/node.ts'
import { drawn, line, sheet, type Written } from './helpers/cite.ts'

const textOf = ({ citations: [first] }: CiteAnswer, role: string) =>
  first?.regions.filter((part) => part.role === role).map(({ text }) => text) ?? []
/** The font of these files is not embedded, which is always said. */
const notesOf = ({ citations: [first] }: CiteAnswer) =>
  first?.notes.filter((note) => !note.includes('The file omits the font')) ?? []
const short = (answer: CiteAnswer) => [answer.found, textOf(answer, 'place').join(' ')]
/** A citation as another program gets it. */
const copy = (citation: Citation | undefined): Citation => JSON.parse(JSON.stringify(citation))

const columns = [72, 172, 272, 372, 472]
const heads = ['Unit', 'Output power (W)', 'Noise (dBA)', 'Result']
const fans = (b = '') => {
  const table = drawn(columns, 700, [
    heads,
    ['Fan A', '23.4', '51', 'Pass'],
    ['Fan B', b, '-', 'n/a'],
    ['Fan C', '25.1', '49', 'Fail'],
  ])
  // A line through the output of fan C.
  return sheet(table.words, `${table.lines} ${line(176, 629, 200, 629)}`)
}
const file = fans()

describe('ask for a value by its names', () => {
  it('finds the cell of a row and a heading, with its number and its unit', async () => {
    const answer = await cite(file, { row: 'Fan A', heading: 'Output power (W)' })
    expect([...short(answer), notesOf(answer)]).toEqual(['yes', '23.4', []])
    expect(answer.reason).toBe(
      '"23.4" stands on page 1 in the row "Fan A" under "Output power (W)".',
    )
    expect(answer.citations[0]).toMatchObject({
      row: 'Fan A',
      heading: 'Output power (W)',
      value: { kind: 'words', value: 23.4, unit: 'W' },
    })
    expect(answer.citations[0]).not.toHaveProperty('find')
    expect([textOf(answer, 'label'), textOf(answer, 'heading')]).toEqual([
      ['Fan A'],
      ['Output power (W)'],
    ])
  })

  it('takes another order, small letters and a missing unit for the same name', async () => {
    for (const [row, heading] of [
      ['fan a', 'output power'],
      ['A fan', 'Power, output'],
      ['Fan A', ['Output', 'power']],
    ] as const) {
      const answer = await cite(file, { row, heading })
      expect([...short(answer), notesOf(answer)]).toEqual(['yes', '23.4', []])
    }
    // Another unit is another column.
    expect((await cite(file, { row: 'Fan A', heading: 'Output power (mW)' })).found).toBe('no')
  })

  it('says how the file names a row or a column when the question has a shorter name', async () => {
    const answer = await cite(file, { row: 'Fan A', heading: 'Out. pow.' })
    expect(short(answer)).toEqual(['yes', '23.4'])
    expect(notesOf(answer)).toEqual([
      'The column is called "Output power (W)" in the file, and the question says "Out. pow.".',
    ])
    const table = drawn([...columns, 572], 700, [
      ['Mode', 'Power density', 'Power', 'Median', 'Minimum'],
      ['Low', '1.5', '2.5', '3.5', '4.5'],
    ])
    const powers = sheet(table.words, table.lines)
    const ask = async (heading: string) => short(await cite(powers, { row: 'Low', heading }))
    // The whole name counts more than a longer one with the same words.
    expect(await ask('Power')).toEqual(['yes', '2.5'])
    expect(await ask('density')).toEqual(['yes', '1.5'])
    expect(await ask('min.')).toEqual(['yes', '4.5'])
  })

  it('names the half that it found when there is no such cell', async () => {
    const heading = await cite(file, { row: 'Fan A', heading: 'Weight' })
    expect(heading).toMatchObject({ found: 'no', citations: [] })
    expect(heading.reason).toBe(
      'The row "Fan A" is on page 1. No heading there says "Weight". The headings of this row are "Output power (W)", "Noise (dBA)", "Result".',
    )
    const row = await cite(file, { row: 'Fan D', heading: 'Output power' })
    expect([row.found, row.reason]).toEqual([
      'no',
      'The heading "Output power" is on page 1. No row there says "Fan D". The rows are "Fan A", "Fan C".',
    ])
    expect((await cite(file, { row: 'Pump', heading: 'Weight' })).reason).toBe(
      'No table was found with the row "Pump" and the heading "Weight".',
    )
  })

  it('reports an empty cell, a dash and a crossed-out value and takes no neighbor', async () => {
    const empty = await cite(file, { row: 'Fan B', heading: 'Output power' })
    expect(empty.reason).toBe(
      'The cell on page 1 in the row "Fan B" under "Output power (W)" is empty.',
    )
    expect(empty.citations[0]?.regions[0]).not.toHaveProperty('text')
    expect(empty.citations[0]).not.toHaveProperty('value')
    expect(notesOf(empty)).toEqual(['This cell is empty. The page has no words at this place.'])
    for (const [heading, text] of [
      ['Noise', '-'],
      ['Result', 'n/a'],
    ] as const) {
      const answer = await cite(file, { row: 'Fan B', heading })
      expect(short(answer)).toEqual(['yes', text])
      expect(answer.reason).toContain('can mean that it has no value')
      expect(answer.citations[0]).not.toHaveProperty('value')
    }
    expect(await cite(file, { row: 'Fan C', heading: 'Output power' })).toMatchObject({
      found: 'unclear',
      reason: expect.stringContaining('A line runs through it, so it can be crossed out.'),
    })
  })

  it('does not call a cell with a drawing in it empty', async () => {
    const { words, lines } = drawn([72, 172, 272, 372], 700, [
      ['Unit', 'Tested', 'Power (W)'],
      ['Fan A', '', '23.4'],
      ['Fan B', '', '25.1'],
    ])
    const checked = sheet(words, `${lines} 210 670 m 216 664 l 226 677 l S`)
    const a = await cite(checked, { row: 'Fan A', heading: 'Tested' })
    expect([a.found, a.reason]).toEqual([
      'unclear',
      'The cell on page 1 in the row "Fan A" under "Tested" has no words. Something is drawn there, so look at the picture.',
    ])
    const b = await cite(checked, { row: 'Fan B', heading: 'Tested' })
    expect([b.found, b.reason]).toEqual([
      'yes',
      'The cell on page 1 in the row "Fan B" under "Tested" is empty.',
    ])
  })

  it('names all rows of a cell that goes over several of them', async () => {
    const cells = [
      heads,
      ['Fan A', '', '51'],
      ['Fan B', '24.7', '52'],
      ['Fan C', '', '49'],
      ['Fan D', '26', '48'],
    ]
    const table = drawn(columns, 700, cells, [
      [1, 1],
      [2, 1],
    ])
    const joined = sheet(table.words, table.lines)
    for (const row of ['Fan A', 'Fan B', 'Fan C']) {
      const answer = await cite(joined, { row, heading: 'Output power' })
      expect(short(answer)).toEqual(['yes', '24.7'])
      expect(notesOf(answer)[0]).toBe('This cell goes over 3 rows: "Fan A", "Fan B" and "Fan C".')
    }
    const alone = await cite(joined, { row: 'Fan D', heading: 'Output power' })
    expect([...short(alone), notesOf(alone)]).toEqual(['yes', '26', []])
  })

  it('never joins the row of one table with the heading of another one', async () => {
    const [left, right] = [
      drawn([72, 172, 272], 700, [
        ['Unit', 'Speed'],
        ['Fan A', '1200'],
        ['Fan B', '1500'],
      ]),
      drawn([320, 420, 520], 700, [
        ['Part', 'Weight'],
        ['Bolt', '12'],
        ['Nut', '15'],
      ]),
    ]
    const two = sheet([...left.words, ...right.words], `${left.lines} ${right.lines}`)
    const known = await cite(two, { find: '12' })
    expect(textOf(known, 'label')).toEqual(['Bolt'])
    const answer = await cite(two, { row: 'Fan A', heading: 'Weight' })
    expect([answer.found, answer.citations]).toEqual(['no', []])
    expect(answer.reason).toBe(
      'The row "Fan A" is on page 1, and the heading "Weight" is on page 1. No cell has both names.',
    )
  })

  it('gives all places when several fit, and takes words of near', async () => {
    const [cold, warm] = [
      drawn([72, 172, 272], 700, [
        ['Cold run', 'Power'],
        ['Fan A', '1.1'],
        ['Fan B', '2.2'],
      ]),
      drawn([72, 172, 272], 500, [
        ['Warm run', 'Power'],
        ['Fan A', '3.3'],
        ['Fan B', '4.4'],
      ]),
    ]
    const two = sheet([...cold.words, ...warm.words], `${cold.lines} ${warm.lines}`)
    const answer = await cite(two, { row: 'Fan A', heading: 'Power' })
    expect([answer.found, answer.citations.map(({ regions }) => regions[0]?.text)]).toEqual([
      'unclear',
      ['1.1', '3.3'],
    ])
    expect(answer.reason).toMatch(
      /^2 cells fit on page 1: "1\.1" .* with "Cold"; .* with "Warm"\. Set "near" to words that only the right one has\.$/u,
    )
    expect(short(await cite(two, { row: 'Fan A', heading: 'Power', near: 'warm run' }))).toEqual([
      'yes',
      '3.3',
    ])
    // One name is not enough where the table has the other one.
    const row = await cite(file, { row: 'Fan A' })
    expect([row.found, row.citations.length]).toEqual(['unclear', 3])
    expect(row.reason).toContain('Set "heading", or set "near" to words')
  })

  it('needs one name in a form and in a list', async () => {
    const list = (rows: readonly (readonly [string, string])[]) =>
      rows.flatMap(([name, value], i): Written[] => [
        [name, 72, 640 - 20 * i],
        [value, 200, 640 - 20 * i],
      ])
    const form = sheet([
      ['Rated power: 40 W', 72, 700],
      ...list([
        ['Weight', '12.5 kg'],
        ['Height', '85 cm'],
        ['Width', '60 cm'],
      ]),
    ])
    const power = await cite(form, { row: 'rated power' })
    expect([...short(power), textOf(power, 'label')]).toEqual(['yes', '40 W', ['Rated power:']])
    expect(short(await cite(form, { row: 'Height' }))).toEqual(['yes', '85 cm'])
    expect((await cite(form, { row: 'Depth' })).found).toBe('no')
  })
})

describe('a citation of a value that was asked for by its names', () => {
  it('opens again, also for an empty cell', async () => {
    for (const row of ['Fan A', 'Fan B']) {
      const { citations } = await cite(file, { row, heading: ['Output power'] })
      const again = await openCitation(copy(citations[0]), { file })
      expect([again.same, again.checks]).toEqual([
        'yes',
        expect.objectContaining({ file: true, pixels: true, parts: true }),
      ])
    }
  })

  it('does not open for another question or another value', async () => {
    const a = copy((await cite(file, { row: 'Fan A', heading: 'Output power' })).citations[0])
    const wrong = await openCitation({ ...a, row: 'Fan C' }, { file })
    expect([wrong.same, wrong.reason]).toEqual([
      'no',
      'The file is the same. The place does not have the names "Fan C > Output power", and it says "23.4".',
    ])
    const b = copy((await cite(file, { row: 'Fan B', heading: 'Output power' })).citations[0])
    // The cell has a value in a later version.
    expect((await openCitation(b, { file: fans('24.2') })).same).not.toBe('yes')
  })

  it('keeps the names of the question and refuses wrong ones', async () => {
    const { citations } = await cite(file, { row: ['Fan A'], heading: 'Noise' })
    const citation = copy(citations[0])
    expect(checkCitation(citation)).toEqual(citation)
    for (const change of [{ row: 5 }, { heading: [] }, { row: 'x'.repeat(500) }, { find: '51' }])
      expect(() => checkCitation({ ...citation, ...change })).toThrow()
  })
})

describe('the options', () => {
  it('names what does not fit together', async () => {
    const wrong = [
      [{ row: '' }, 'Set "row" to a text of 1 to 400 letters.'],
      [{ heading: [] }, 'Set "heading" to one name'],
      [{ row: 'Fan A', find: '23.4' }, '"row" and "heading" for one that you do not know'],
      [{ row: 'Fan A', region: { x: 0, y: 0, width: 9, height: 9 } }, 'Set "row" or "region"'],
    ] as const
    for (const [options, message] of wrong)
      await expect(cite(file, options)).rejects.toThrow(message)
  })

  it('answers the same in a browser', async () => {
    const question = { row: 'Fan A', heading: 'Noise' }
    const inBrowser = await citeInBrowser(new Blob([Uint8Array.from(file)]), question)
    const { regions, value } = (await cite(file, question)).citations[0] ?? {}
    expect(inBrowser.citations[0]).toMatchObject({ regions, value })
  })

  it('says when not all cells with a name were read', async () => {
    const cells = Array.from(
      { length: 18 * 18 },
      (_, i): Written => ['1', 40 + 28 * (i % 18), 760 - 38 * Math.floor(i / 18)],
    )
    const answer = await cite(sheet(cells), { row: '1' })
    expect(answer.found).toBe('unclear')
    expect(answer.reason).toContain('Very many cells on page 1 have these words')
  })
})
