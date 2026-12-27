import { expect, it } from 'vitest'
import { collect, type Job } from '../src/collect/index.ts'
import { drawn, sheets } from './helpers/cite.ts'

async function linesOf(input: Uint8Array, values: Job['values']) {
  const answer = await collect([{ name: 'one.pdf', input }], { values }).next()
  if (answer.done) throw new Error('Expected one file')
  return answer.value.lines
}

it('keeps split words, short forms and a second place when several questions use a page', async () => {
  const report = (value: string) =>
    drawn([72, 200, 300], 700, [
      ['Mo del', value],
      ['Maximum', '312'],
      ['Output', '27'],
    ])
  const input = sheets([report('12'), report('18')])
  const model = { row: 'Model', page: 1 }
  const lines = await linesOf(input, {
    first: model,
    short: { row: 'Max.', page: 1 },
    both: { row: 'Model' },
    again: model,
    copy: model,
  })
  expect(lines).toMatchObject([
    { text: '12', page: 1 },
    { text: '312', page: 1 },
    { state: 'unclear', citations: [{ picture: { page: 1 } }, { picture: { page: 2 } }] },
    { text: '12', page: 1 },
    { text: '12', page: 1 },
  ])
  expect(lines?.[4]?.picture?.bytes).not.toBe(lines?.[3]?.picture?.bytes)
  expect(lines?.[4]?.picture?.bytes).toEqual(lines?.[3]?.picture?.bytes)
  expect(lines?.[3]?.citations).toEqual(lines?.[0]?.citations)
  expect(lines?.[3]?.picture?.bytes).toEqual(lines?.[0]?.picture?.bytes)
})

it('counts weak matches without a row name toward the page limit', async () => {
  const input = sheets(Array.from({ length: 41 }, () => drawn([72, 200], 700, [['Calibrate']])))
  const lines = await linesOf(input, { field: { row: 'Company' } })
  expect(lines).toMatchObject([
    { state: 'unclear', notes: [expect.stringContaining('1 more page')], citations: [] },
  ])
})
