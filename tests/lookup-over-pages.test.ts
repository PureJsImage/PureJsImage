import { expect, it } from 'vitest'
import { cite, openCitation, readTables } from '../src/cite/node.ts'
import { answersOf } from '../src/collect/file.ts'
import { checkedJob } from '../src/collect/job.ts'
import { browserInput } from '../src/view/browser-input.ts'
import { drawn, sheets, type Written } from './helpers/cite.ts'

const x = [50, 160, 260, 360]
function report(second = 'B1', heading = 'Power', mark = true) {
  const first = drawn(x, 640, [
    ['Port', heading, 'Limit'],
    ['A1', '10.2', '17'],
    ['A2', '11.2', '18'],
  ])
  const next = (name: string, value: string) => {
    const page = drawn(x, 710, [
      [name, value, '28'],
      [`${name}b`, '21.2', '29'],
    ])
    const words: Written[] = mark ? [['Continued', 50, 740], ...page.words] : page.words
    return { ...page, words }
  }
  return sheets([first, next(second, '20.2'), next('C1', '30.2')])
}

it('filters rows and headings after joining the pages', async () => {
  const file = report()
  const power = await readTables(file, { heading: 'Power' })
  expect(power.tables.map((t) => t.headingsOn)).toEqual([undefined, 1, 1])
  expect(power.tables.flatMap((t) => t.rows.map((r) => r.values[0]?.text))).toEqual([
    '10.2',
    '11.2',
    '20.2',
    '21.2',
    '30.2',
    '21.2',
  ])
  const single = await readTables(file, { page: 3, heading: 'Power' })
  expect(single.tables[0]).toMatchObject({ page: 3, headingsOn: 1 })
  const row = await readTables(file, { row: 'B1', heading: 'Power' })
  expect(row.tables[0]?.rows[0]?.values[0]?.text).toBe('20.2')
})

it('gives the printed page of the heading and leaves it out of the picture', async () => {
  const file = report()
  const question = { row: 'C1', heading: 'Power' }
  const answer = await cite(file, question)
  expect(answer.found).toBe('yes')
  expect(answer.reason).toContain('The heading stands on page 1.')
  expect(answer.citations[0]).toMatchObject({ picture: { page: 3 }, value: { value: 30.2 } })
  expect(answer.citations[0]?.regions).toContainEqual(
    expect.objectContaining({ role: 'heading', text: 'Power', page: 1 }),
  )
  expect(answer.picture?.shows).not.toContain('heading')
  const reopened = await openCitation(JSON.stringify(answer.citations[0]), { file })
  expect(reopened.same).toBe('yes')
  expect((await cite(file, { ...question, page: 3 })).citations).toEqual(answer.citations)
})

it('keeps both answers when the name is repeated below the page break', async () => {
  const file = report('A1')
  const question = { row: 'A1', heading: 'Power' }
  const answer = await cite(file, question)
  expect(answer.found).toBe('unclear')
  expect(answer.citations.map((c) => c.value?.value)).toEqual([10.2, 20.2])
  const job = await checkedJob({ values: { power: question } })
  const { lines } = await answersOf({ name: 'ports.pdf', host: browserInput(file) }, job, {})
  expect(lines[0]).toMatchObject({ state: 'unclear' })
  expect(lines[0]?.citations).toHaveLength(2)
})

it('warns when there was space for more rows above the break', async () => {
  const file = report('B1', 'Power', false)
  const answer = await cite(file, { row: 'B1', heading: 'Power' })
  expect(answer.found).toBe('unclear')
  expect(answer.reason).toContain('not certain')
  expect(answer.citations[0]?.value?.value).toBe(20.2)
})

it('does not join tables across an empty page', async () => {
  const first = drawn(x, 720, [
    ['Port', 'Power', 'Limit'],
    ['A1', '10', '12'],
    ['A2', '11', '13'],
  ])
  const rest = drawn(x, 720, [
    ['B1', '20', '22'],
    ['B2', '21', '23'],
  ])
  const file = sheets([first, { words: [], lines: '' }, rest])
  const answer = await cite(file, { row: 'B1', heading: 'Power' })
  expect(answer.found).toBe('no')
})

it('keeps the outer name of a row before its name on this page', async () => {
  const columns = [45, 117, 201, 310, 415]
  const first = drawn(
    columns,
    180,
    [
      ['Set', 'Port', 'Power', 'Limit'],
      ['Bank A', 'Port A1', '10.2', '10.7'],
      ['', 'Port A2', '11.2', '11.7'],
      ['', 'Port A3', '12.2', '12.7'],
      ['', 'Port A4', '13.2', '13.7'],
    ],
    [
      [1, 0],
      [2, 0],
      [3, 0],
    ],
  )
  const rest = drawn(
    columns,
    734,
    [
      ['', 'Port B1', '20.2', '20.7'],
      ['', 'Port B2', '21.2', '21.7'],
      ['Bank B', 'Port B3', '22.2', '22.7'],
      ['', 'Port B4', '23.2', '23.7'],
    ],
    [
      [0, 0],
      [2, 0],
    ],
  )
  const file = sheets([first, rest])
  const answer = await cite(file, { row: ['Bank A', 'Port B1'], heading: 'Power' })
  const labels = answer.citations[0]?.regions.filter((part) => part.role === 'label')
  expect(labels).toMatchObject([{ text: 'Bank A', page: 1 }, { text: 'Port B1' }])
  expect(answer.citations[0]?.value?.value).toBe(20.2)
})

it('reads a group on the page with the heading', async () => {
  const first = drawn(x, 160, [
    ['Port', 'Power', 'Limit'],
    ['Normal', '', ''],
    ['A1', '10', '11'],
    ['A2', '12', '13'],
    ['A3', '14', '15'],
  ])
  const next = drawn(x, 740, [
    ['B1', '20', '21'],
    ['B2', '22', '23'],
    ['B3', '24', '25'],
  ])
  const grouped = { ...first, lines: `${first.lines} 0.9 g 51 121 308 18 re f 0 g` }
  const file = sheets([grouped, next])
  const question = { row: ['Normal', 'B1'], heading: 'Power' }
  const result = await cite(file, question)
  expect(result.citations[0]?.regions).toContainEqual(
    expect.objectContaining({ role: 'context', text: 'Normal', page: 1 }),
  )
  expect(result.citations[0]?.value?.value).toBe(20)
  expect((await openCitation(JSON.stringify(result.citations[0]), { file })).same).toBe('yes')
  const filtered = await readTables(file, question)
  expect(filtered.tables).toMatchObject([{ page: 2, rows: [{ group: 'Normal', row: ['B1'] }] }])
  // Repeated headings do not end a group.
  const repeated = drawn(x, 740, [
    ['Port', 'Power', 'Limit'],
    ['B1', '20', '21'],
    ['B2', '22', '23'],
    ['B3', '24', '25'],
  ])
  const again = await cite(sheets([grouped, repeated]), { ...question, page: 2 })
  expect(again.citations[0]?.regions).toContainEqual(
    expect.objectContaining({ role: 'context', text: 'Normal', page: 1 }),
  )
})

it('looks for the unit column on the page with the heading', async () => {
  const first = drawn(x, 145, [
    ['Port', 'Power', 'Unit'],
    ['A1', '10', 'mW'],
    ['A2', '11', 'mW'],
    ['A3', '12', 'mW'],
  ])
  const next = drawn(x, 740, [
    ['B1', '20', 'mW'],
    ['B2', '21', 'mW'],
    ['B3', '22', 'mW'],
  ])
  const file = sheets([first, next])
  const job = await checkedJob({ values: { power: { row: 'B1', heading: 'Power', unit: 'W' } } })
  const result = await answersOf({ name: 'units.pdf', host: browserInput(file) }, job, {})
  expect(result.lines[0]).toMatchObject({ page: 2, value: 0.02, unit: 'W' })
})

it('checks the row name and the heading where a row begins', async () => {
  const first = drawn(x, 160, [
    ['Port', 'Power', 'Limit'],
    ['A1', '10', '11'],
    ['A2', '12', '13'],
    ['A3', '', '15'],
  ])
  const next = drawn(x, 740, [
    ['', '20', ''],
    ['B2', '22', '23'],
    ['B3', '24', '25'],
  ])
  const file = sheets([first, next])
  const answer = await cite(file, { row: 'A3', heading: 'Power', page: 2 })
  expect(answer.citations[0]?.regions).toMatchObject([
    { role: 'place', text: '20' },
    { role: 'label', text: 'A3', page: 1 },
    { role: 'heading', text: 'Power', page: 1 },
  ])
  expect(answer.picture?.shows).not.toContain('label')
  expect((await openCitation(JSON.stringify(answer.citations[0]), { file })).same).toBe('yes')
})
