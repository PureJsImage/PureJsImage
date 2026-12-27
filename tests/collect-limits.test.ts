import { expect, it } from 'vitest'
import { cite, openCitation, readTables } from '../src/cite/index.ts'
import { collect, type Job } from '../src/collect/index.ts'
import { drawn, sheet } from './helpers/cite.ts'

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
