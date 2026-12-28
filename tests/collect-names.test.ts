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

it('flags separate readings in the same drawn cell under a named column', async () => {
  const input = sheets([
    drawn(
      [40, 150, 250, 350, 460],
      700,
      [
        ['Test', 'State', 'Limit', 'Reading'],
        ['Speed', 'Low', '9', '12 W'],
        ['', '', '', '14 W'],
      ],
      [
        [1, 0],
        [1, 1],
        [1, 2],
        [1, 3],
      ],
    ),
  ])
  const lines = await linesOf(input, { a: { each: 'Test', heading: 'Reading' } })
  expect(lines).toMatchObject([{ state: 'look', text: '12 W 14 W', item: 'Speed' }])
  expect(lines[0]?.notes.join(' ')).toContain('separate lines')
})

it('points out a unit just below a number when the citation stops at the number', async () => {
  const input = sheets([
    {
      lines: '',
      words: [
        ['Test', 40, 700],
        ['State', 150, 700],
        ['Limit', 250, 700],
        ['Reading', 350, 700],
        ['Speed', 40, 680],
        ['Low', 150, 680],
        ['9', 250, 680],
        ['12', 350, 680],
        ['mg/L', 350, 669],
        ['Pressure', 40, 645],
        ['Low', 150, 645],
        ['8', 250, 645],
        ['14', 350, 645],
      ],
    },
  ])
  const lines = await linesOf(input, { a: { each: 'Test', heading: 'Reading' } })
  expect(lines[0]).toMatchObject({
    state: 'look',
    text: '12',
    notes: [expect.stringContaining('mg/L')],
  })
  expect(lines.at(-1)).toMatchObject({ state: 'yes', text: '14' })
})

it('flags a unit included in the names beside a merged limit', async () => {
  const input = sheets([
    drawn(
      [40, 150, 250, 320, 410, 490],
      700,
      [
        ['Test', 'State', 'Unit', 'Limit', 'Reading'],
        ['Speed', 'Low', 'kHz', '25', '10'],
        ['Speed', 'High', '', '', '12'],
        ['Speed', 'Low', 'kHz', '27', '11'],
        ['Speed', 'High', '', '', '15'],
      ],
      [
        [1, 2],
        [1, 3],
        [3, 2],
        [3, 3],
      ],
    ),
  ])
  const lines = await linesOf(input, { a: { each: 'Test', heading: 'Limit' } })
  expect(lines.find((line) => line.text === '27')?.notes.join(' ')).toContain('"kHz" can be a unit')
})
