import { describe, expect, it } from 'vitest'
import { findChanges } from '../src/changes/node.ts'
import type { DocumentChanges } from '../src/changes/types.ts'
import { paper } from './helpers/changes.ts'

type Text = readonly [number, number, string]
interface Sheet {
  readonly lines: readonly Text[]
  readonly shapes?: string
}

async function compare(old: readonly Sheet[], next: readonly Sheet[]): Promise<DocumentChanges> {
  const changes = await findChanges(paper(old, 300), paper(next, 300))
  if (changes.kind !== 'documents') throw new Error('Expected documents')
  return changes
}
/** Kind, old words, new words and what they belong to. */
const said = ({ words }: DocumentChanges) =>
  words.map(({ kind, old, new: next, near }) => [kind, old?.text, next?.text, near])

/** Words of a map: left, distance from the top and text. */
const names: readonly Text[] = [
  [60, 46, '47'],
  [150, 41, 'Beach'],
  [240, 45, '49'],
  [60, 58, 'Antonio'],
  [150, 61, 'Total'],
  [240, 59, 'Lake'],
  [330, 58, '80'],
  [420, 62, 'Total'],
  [60, 73, 'Antonio'],
  [150, 72, 'Total'],
  [240, 76, 'Woodruff'],
  [150, 84, '19'],
  [240, 86, 'Lake'],
  [330, 87, '49'],
  [420, 88, 'Lake'],
  [60, 104, 'East'],
  [240, 101, '49'],
  [420, 96, '85'],
  [60, 113, '47'],
  [150, 115, 'Woodruff'],
  [420, 115, 'Total'],
  [60, 131, '49'],
  [330, 127, '19'],
  [420, 132, '85'],
  [60, 140, 'Total'],
  [150, 139, 'Total'],
  [240, 145, '19'],
  [330, 145, 'Beach'],
  [420, 145, 'Lake'],
]
const columns = [72, 220, 330, 440]
const table = (rows: readonly (readonly string[])[], top = 80): Text[] =>
  rows.flatMap((row, i) =>
    row.flatMap((text, k): Text[] => (text ? [[columns[k] ?? 72, top + 18 * i, text]] : [])),
  )
const head = ['Device', 'Power (W)', 'Limit (W)', 'Result']
const beta = ['Beta', '16', '25', 'Pass']
const powers = (alpha: string, limit = '60') =>
  table([head, ['Alpha', alpha, limit, 'Pass'], beta, ['Gamma', '12', '28', 'Fail']])

describe('values of a table', () => {
  it('names a change of a sign, a raised digit and a digit that went to the next cell', async () => {
    const pairs = [
      ['45', '-45'],
      ['10\xB2', '102'],
    ] as const
    for (const [old, next] of pairs)
      expect(said(await compare([{ lines: powers(old) }], [{ lines: powers(next) }]))).toEqual([
        ['value', old, next, 'Alpha, Power (W)'],
      ])
    // In the middle of a cell, "12 34" and "1 234" are equally wide.
    const middle = (first: string, second: string): Sheet => ({
      lines: [
        [72, 80, 'Alpha'],
        [220 - 3 * first.length, 80, first],
        [330 - 3 * second.length, 80, second],
      ],
    })
    expect(said(await compare([middle('12', '34')], [middle('1', '234')]))).toEqual([
      ['value', '12', '1', 'Alpha'],
      ['value', '34', '234', 'Alpha'],
    ])
  })

  it('tells a value below another heading or beside another name', async () => {
    const alpha = (...row: string[]) => [{ lines: table([head, ['Alpha', ...row], beta]) }]
    expect((await compare(alpha('45', '', 'Pass'), alpha('', '45', 'Pass'))).words).toMatchObject([
      {
        kind: 'cell',
        old: { text: '45' },
        new: { text: '45' },
        was: 'Alpha, Power (W)',
        near: 'Alpha, Limit (W)',
      },
    ])
    // The same table with other widths.
    const narrow = alpha('45', '', 'Pass').map(({ lines }) => ({
      lines: lines.map(([x, y, text]): Text => [72 + 0.7 * (x - 72), y, text]),
    }))
    expect(said(await compare(alpha('45', '', 'Pass'), narrow))).toEqual([])
  })

  it('finds the mark that moved between equal marks', async () => {
    const marks = (...gamma: string[]): Sheet => {
      const rows = [head, ['Alpha', 'X', 'X', ''], ['Beta', 'X', '', 'X'], ['Gamma', ...gamma]]
      // Some programs store a table column by column.
      return { lines: table([...rows, ['Delta', '', 'X', 'X']]).toSorted((a, b) => a[0] - b[0]) }
    }
    const { words } = await compare([marks('X', '', 'X')], [marks('', 'X', 'X')])
    expect(words).toMatchObject([
      { kind: 'cell', was: 'Gamma, Power (W)', near: 'Gamma, Limit (W)' },
    ])
  })

  it('finds each changed cell of random tables whose values are nearly all equal', async () => {
    let seed = 7
    const random = (below: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return (seed >>> 8) % below
    }
    const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Eta', 'Zeta', 'Kappa']
    const top = ['Device', 'Low', 'Middle', 'High']
    for (let run = 0; run < 8; run++) {
      const values =
        [
          ['X', ''],
          ['Pass', 'Fail'],
          ['12', '45', '7'],
        ][random(3)] ?? []
      const value = () => values[random(values.length)] ?? ''
      const old = names.map((name) => [name, value(), value(), value()])
      const next = old.map((row) => [...row])
      const [i, k, text] = [random(names.length), 1 + random(3), value()]
      const row = next[i] ?? []
      const before = row[k]
      row[k] = text
      // In half of the cases, all rows below a new one move down.
      const added = random(2) ? ['Theta', value(), value(), value()] : []
      if (added.length) next.splice(random(names.length), 0, added)
      const byColumn = random(2)
      const sheet = (rows: string[][]): Sheet => {
        const lines = table([top, ...rows])
        return { lines: byColumn ? lines.toSorted((a, b) => a[0] - b[0]) : lines }
      }
      const told = said(await compare([sheet(old)], [sheet(next)]))
      const whole = added.filter(Boolean).join(' ')
      const one = before && text ? (/\d/u.test(text) ? 'value' : 'words') : text ? 'new' : 'gone'
      const cell = [one, before || undefined, text || undefined, `${names[i]}, ${top[k]}`]
      expect(told).toEqual(expect.arrayContaining(before === text ? [] : [cell]))
      if (whole) expect(told).toContainEqual(['new', undefined, whole, undefined])
      expect(told).toHaveLength((before === text ? 0 : 1) + (whole ? 1 : 0))
    }
  })

  it('takes no cell of another row for the heading', async () => {
    const rows = (power: string): Sheet => ({
      lines: table([head, ['Alpha', 'Pending', '30', 'Pass'], ['Beta', power, '25', 'Pass']]),
    })
    expect(said(await compare([rows('16')], [rows('27')]))).toEqual([
      ['value', '16', '27', 'Beta, Power (W)'],
    ])
  })

  it('keeps titles in place when the values below them are exchanged', async () => {
    const part = (title: string, power: string): Sheet => ({
      lines: [[72, 60, title], ...powers(power)],
    })
    const old = [part('Before repair', '45'), part('After repair', '9')]
    const next = [part('Before repair', '9'), part('After repair', '45')]
    expect(said(await compare(old, next))).toEqual([
      ['value', '45', '9', 'Alpha, Power (W)'],
      ['value', '9', '45', 'Alpha, Power (W)'],
    ])
  })

  it('sees a smaller digit above the line', async () => {
    const whole = { lines: [[72, 80, 'Gain'] as const, [200, 80, '45'] as const] }
    const raised = {
      lines: [[72, 80, 'Gain'] as const, [200, 80, '4'] as const],
      shapes: 'BT /F 6 Tf 206.2 225 Td (5) Tj ET',
    }
    const { words, figures } = await compare([whole], [raised])
    expect([...words, ...figures].length).toBeGreaterThan(0)
  })
})

describe('running text', () => {
  it('lists a lost word when an equal one moves to its place', async () => {
    const text = (line: string): Sheet => ({
      lines: [
        [72, 80, 'The laboratory near the main line has two of them.'],
        [72, 98, line],
      ],
    })
    const old = [text('Of 12 the pump pump valve was cleaned')]
    const next = [text('Of 12 main the pump days valve was cleaned')]
    expect(said(await compare(old, next)).map(([, before, after]) => [before, after])).toEqual([
      [undefined, 'main'],
      ['pump', 'days'],
    ])
  })
})

describe('lines at the top of pages', () => {
  const sheets = (titles: readonly string[]) =>
    titles.map(
      (title, i): Sheet => ({
        lines: [
          [72, 15, title],
          [72, 150, `The text of part ${'ABCDEFGHIJ'[i]} is here`],
        ],
      }),
    )

  it('tells numbers of batches from numbers of pages', async () => {
    const count = (first: number, word: string) =>
      sheets([0, 1, 2].map((i) => `${word} ${first + i}`))
    expect((await compare(count(101, 'Batch'), count(201, 'Batch'))).words).toMatchObject([
      { kind: 'running', old: { text: 'Batch 101' }, new: { text: 'Batch 201' }, times: 3 },
    ])
    const cover: Sheet = { lines: [[72, 150, 'A new cover']] }
    const more = [cover, ...count(1, 'Page')].map(
      (sheet, i): Sheet =>
        i
          ? { lines: sheet.lines.map(([x, y, text]) => [x, y, y < 20 ? `Page ${i + 1}` : text]) }
          : sheet,
    )
    expect(said(await compare(count(1, 'Page'), more))).toEqual([
      ['new', undefined, 'A new cover', undefined],
    ])
  })

  it('tells a title that stands on other pages than before', async () => {
    const [high, low] = ['High voltage', 'Low voltage']
    const old = sheets([high, high, low, low, low])
    expect(said(await compare(old, sheets([high, high, high, low, low])))).toEqual([
      ['running', low, high, undefined],
    ])
  })

  it('counts the pages that lost their number', async () => {
    const pages = (from: number) =>
      sheets(Array.from({ length: 10 }, (_, i) => (i < from ? '' : `${i + 1}`))).map(
        ({ lines }) => ({
          lines: lines.filter(([, , text]) => text),
        }),
      )
    const { words, figures } = await compare(pages(0), pages(8))
    expect(words).toMatchObject([{ kind: 'running', old: { text: '1' }, times: 8 }])
    expect(figures).toEqual([])
  })

  it('says how many pages there were when equal ones are gone', async () => {
    const slip = { lines: [[72, 15, 'Retest required'] as const] }
    const { notes } = await compare([slip, slip, slip], [slip, slip])
    expect(notes).toEqual(['The new file has 2 pages, and the old one has 3.'])
  })
})

describe('words of a map', () => {
  it('tells two names of a map that traded their places', async () => {
    const [one, two] = [5, 15]
    const swapped = names.map(([x, y, text], i): Text => {
      const other = i === one ? names[two] : i === two ? names[one] : undefined
      return [x, y, other?.[2] ?? text]
    })
    const found = said(await compare([{ lines: names }], [{ lines: swapped }]))
    for (const name of ['East', 'Lake']) expect(found.flat().join(' ')).toContain(name)
    expect(found.map(([kind]) => kind)).not.toContain('cell')
  })

  it('says nothing about a map whose words have lower boxes in another file', async () => {
    // A program that saves a page again can cut each word at the height of its letters.
    const drawn = (cut: boolean): Sheet => ({
      lines: [],
      shapes: names
        .map(([x, y, text]) => {
          const clip = cut ? `${x - 1} ${299.6 - y} 60 8.6 re W n` : ''
          return `q ${clip} BT /F 11 Tf ${x} ${300 - y} Td (${text}) Tj ET Q`
        })
        .join('\n'),
    })
    expect((await compare([drawn(false)], [drawn(true)])).summary).toBe('Words: no change')
  })
})
