import { beforeAll, expect, it } from 'vitest'
import { checkCitation, cite, openCitation } from '../src/cite/node.ts'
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
