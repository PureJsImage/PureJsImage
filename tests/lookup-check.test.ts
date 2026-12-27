import { beforeAll, expect, it } from 'vitest'
import { checkCitation, cite, openCitation } from '../src/cite/node.ts'
import { collect, type Job } from '../src/collect/index.ts'
import { drawn, sheets } from './helpers/cite.ts'

const x = [50, 160, 260, 360]
function report(change = '') {
  const table = drawn(x, 160, [
    ['Port', change === 'heading' ? 'Noise' : 'Power', 'Limit'],
    ['A1', '10', '11'],
    ['A2', '12', '13'],
    ['A3', '14', '15'],
  ])
  const title = change === 'title' ? 'Table 2. Gains' : 'Table 1. Losses'
  const first = { ...table, words: [...table.words, [title, 50, 168] as const] }
  const rest = drawn(x, 740, [
    [change === 'row' ? 'D1' : 'B1', '20', '21'],
    ['B2', '22', '23'],
    ['B3', '24', '25'],
  ])
  const gap = { words: [], lines: '' }
  if (change === 'removed') return sheets([rest])
  return sheets(change === 'inserted' ? [first, gap, rest] : [first, rest])
}

const file = report()
let saved: string
beforeAll(async () => {
  saved = JSON.stringify((await cite(file, { row: 'B1', heading: 'Power' })).citations[0])
})

it('checks the heading and title on the earlier page', async () => {
  const answer = await openCitation(saved, { file })
  expect(answer).toMatchObject({
    same: 'yes',
    checks: { words: true, pixels: true, parts: true, value: true },
  })
  expect(answer.regions.slice(-2)).toMatchObject([
    { role: 'heading', page: 1, text: 'Power' },
    { role: 'title', page: 1, text: 'Table 1. Losses' },
  ])
  expect(answer.picture?.shows).not.toContain('heading')
})

it.each(['heading', 'title', 'row', 'removed', 'inserted'])(
  'detects a change to the PDF (%s)',
  async (change) => {
    const result = await openCitation(saved, { file: report(change) })
    expect(result.same).not.toBe('yes')
    if (change === 'heading' || change === 'title' || change === 'row')
      expect(result.checks.words).toBe(false)
  },
)

it('checks the page of a name even in the same file', async () => {
  const citation = checkCitation(saved)
  const regions = citation.regions.map((part) =>
    part.role === 'heading' ? { ...part, page: 2 } : part,
  )
  expect(() => checkCitation({ ...citation, regions })).toThrow(/page/u)
  const moved = citation.regions.map((part) =>
    part.role === 'heading' ? { ...part, y: 99999 } : part,
  )
  expect((await openCitation({ ...citation, regions: moved }, { file })).same).toBe('no')
})

it('keeps the check for a single page from 0.31.0', async () => {
  const { citations } = await cite(file, { row: 'A1', heading: 'Power', page: 1 })
  const saved = JSON.stringify({ ...citations[0], madeBy: 'purejsimage 0.31.0' })
  expect((await openCitation(saved, { file })).same).toBe('yes')
})

it('says where the table began when looking for the value', async () => {
  const answer = await cite(file, { find: '20' })
  expect(answer.reason).toContain('table goes on from page 1')
  expect(answer.reason).toContain('heading "Power" on page 1')
})

it('keeps the reading below a page break once for each row and each value', async () => {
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
  const input = sheets([first, next])
  const job: Job = {
    values: {
      rows: { each: 'row', heading: 'Power' },
      readings: { each: 'value', heading: 'Power', unit: '1', max: { heading: 'Limit' } },
    },
  }
  const [result] = await Array.fromAsync(collect([{ name: 'ports.pdf', input }], job))
  if (!result) throw new Error('No report for ports.pdf.')
  for (const name of ['rows', 'readings']) {
    const lines = result.lines.filter((line) => line.name === name)
    expect(lines.map((line) => line.value)).toEqual([10, 12, 20, 22, 24])
    expect(lines[2]).toMatchObject({ item: 'A3', page: 2, state: 'look' })
    expect(lines[2]?.notes.join(' ')).toContain('not sure')
    expect(lines[2]?.picture?.shows).not.toContain('heading')
  }
  const split = result.lines.find((line) => line.name === 'readings' && line.item === 'A3')
  expect(split?.citations.map((c) => c.picture.page)).toEqual([2, 1])
  expect(split?.max).toBe(15)
})
