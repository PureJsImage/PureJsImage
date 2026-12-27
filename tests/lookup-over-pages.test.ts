import { expect, it } from 'vitest'
import { readTables } from '../src/cite/node.ts'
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
  const row = await readTables(file, { row: 'B1', heading: 'Power' })
  expect(row.tables[0]?.rows[0]?.values[0]?.text).toBe('20.2')
})
