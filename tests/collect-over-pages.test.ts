import { beforeAll, expect, it, vi } from 'vitest'
import * as answers from '../src/cite/ask.ts'
import { openCitation } from '../src/cite/index.ts'
import { Paper } from '../src/cite/paper.ts'
import { noOthers } from '../src/cite/support.ts'
import { collect, type JobValue } from '../src/collect/index.ts'
import { collect as collectNode } from '../src/collect/node.ts'
import { drawn, rowsOfWords, sheet, sheets } from './helpers/cite.ts'

const x = [10, 90, 175, 255]
const head = ['Pump', 'Power (W)', 'Limit (W)']
const first = drawn(x, 110, [head, ['P1', '10', '11'], ['P2', '12', '13'], ['P3', '14', '15']])
const rows = [
  ['P4', '20', '21'],
  ['P5', '23', '22'],
  ['P6', '24', '25'],
]
const next = drawn(x, 140, rows)
const file = (...pages: Parameters<typeof sheets>[0]) => sheets(pages, '270 165')

async function ask(input: Uint8Array, options: JobValue = {}) {
  const power = { each: 'Pump', heading: 'Power (W)', ...options }
  for await (const result of collect([{ name: 'pumps.pdf', input }], { values: { power } }))
    return result.lines
  throw new Error('Missing report')
}

const input = file(
  drawn(x, 110, [head, ['P1', '10', '11'], ['P2', '12', '13'], ['P3', '', '15']]),
  drawn(x, 140, [['', '16', ''], ...rows]),
  drawn(x, 140, [
    ['P7', '30', '31'],
    ['P8', '32', '33'],
    ['P9', '34', '35'],
  ]),
)
let report: Awaited<ReturnType<typeof ask>>
const reads = new Map<number, Set<ReturnType<Paper['text']>>>()
const forgotten = new Set<number>()
beforeAll(async () => {
  const text = Paper.prototype.text
  const read = vi.spyOn(Paper.prototype, 'text').mockImplementation(function (this: Paper, page) {
    const result = text.call(this, page)
    const seen = reads.get(page) ?? new Set()
    seen.add(result)
    reads.set(page, seen)
    return result
  })
  const forget = vi.spyOn(Paper.prototype, 'forget')
  try {
    report = await ask(input, { unit: 'mW', max: { heading: 'Limit' } })
    for (const [page] of forget.mock.calls) forgotten.add(page)
  } finally {
    read.mockRestore()
    forget.mockRestore()
  }
})

it('releases each page and reads its words at most twice', () => {
  expect([...forgotten]).toEqual([1, 2, 3])
  expect(Math.max(...[...reads.values()].map((calls) => calls.size))).toBeLessThanOrEqual(2)
})

it('keeps no page lookup or gray pixels in the rows waiting for citations', async () => {
  const pages = Array.from({ length: 8 }, (_, i) =>
    drawn(x, 75, [head, [`P${2 * i}`, '10', '11'], [`P${2 * i + 1}`, '12', '13']]),
  )
  const cite = vi.spyOn(answers, 'citationOf')
  // A function can keep the whole drawing alive through its closure.
  function hasPageData(value: unknown): boolean {
    if (typeof value === 'function' || ArrayBuffer.isView(value)) return true
    return value !== null && typeof value === 'object' && Object.values(value).some(hasPageData)
  }
  try {
    const lines = await ask(sheets(pages, '540 90'), {
      unit: 'W',
      near: '11 W',
      max: { heading: 'Limit' },
    })
    expect(lines).toHaveLength(16)
    expect(new Set(cite.mock.calls.map(([, , place]) => place.page)).size).toBe(pages.length)
    for (const [, , place] of cite.mock.calls) {
      expect(place).not.toHaveProperty('words')
      expect(place.named.table.others).toBe(noOthers)
      expect(hasPageData(place.context)).toBe(false)
    }
  } finally {
    cite.mockRestore()
  }
})

it('keeps the heading on its page when citing a value two pages later', async () => {
  expect(report.map((line) => line.text)).toEqual([
    '10',
    '12',
    '16',
    '20',
    '23',
    '24',
    '30',
    '32',
    '34',
  ])
  const last = report.at(-1)
  expect(last).toMatchObject({ item: 'P9', page: 3 })
  const citation = last?.citations[0]
  expect(citation?.regions).toContainEqual(
    expect.objectContaining({ role: 'heading', page: 1, text: 'Power (W)' }),
  )
  expect(last?.picture?.shows).not.toContain('heading')
  expect((await openCitation(JSON.stringify(citation), { file: input })).same).toBe('yes')
})

it('uses the printed heading once when the page repeats it', async () => {
  const lines = await ask(file(first, drawn(x, 140, [head, ...rows])))
  expect(lines.map((line) => line.item)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6'])
  expect(
    lines[3]?.citations[0]?.regions.find((part) => part.role === 'heading'),
  ).not.toHaveProperty('page')
})

it('stops looking for tables after the one with the heading', async () => {
  const fans = drawn(x, 110, [
    ['Fan', 'Speed', 'Noise'],
    ['F1', '40', '41'],
    ['F2', '42', '43'],
    ['F3', '44', '45'],
  ])
  const last = drawn(x, 140, [
    ['P7', '30', '31'],
    ['P8', '32', '33'],
    ['P9', '34', '35'],
  ])
  const whole = vi.spyOn(Paper.prototype, 'whole')
  const lines = await ask(file(fans, fans, first, next, last, fans, fans), { each: 'row' })
  const looked = new Set(whole.mock.calls.map(([page]) => page))
  whole.mockRestore()
  expect(lines.map((line) => `${line.page} ${line.item} ${line.text}`)).toEqual([
    '3 P1 10',
    '3 P2 12',
    '3 P3 14',
    '4 P4 20',
    '4 P5 23',
    '4 P6 24',
    '5 P7 30',
    '5 P8 32',
    '5 P9 34',
  ])
  expect(lines[8]?.citations[0]?.regions).toContainEqual(
    expect.objectContaining({ role: 'heading', page: 3, text: 'Power (W)' }),
  )
  // The page after the table can have more of it.
  expect(Math.max(...looked)).toBe(6)
})

it('counts a split row once on the page with the value', () => {
  expect(report[2]).toMatchObject({ page: 2, item: 'P3', max: 15000, within: 'no' })
  expect(report[2]?.citations[1]?.picture.page).toBe(1)
  expect(report[2]?.citations[0]?.regions).toContainEqual(
    expect.objectContaining({ role: 'label', page: 1, text: 'P3' }),
  )
})

it('keeps the group of the last rows above the break', async () => {
  const table = drawn(x, 120, [
    head,
    ['Normal', '', ''],
    ['P1', '10', '11'],
    ['P2', '12', '13'],
    ['P3', '14', '15'],
  ])
  const start = { ...table, lines: `${table.lines} 0.9 g 11 81 243 18 re f 0 g` }
  const lines = await ask(file(start, next), { page: 2 })
  expect(lines).toHaveLength(3)
  expect(lines[0]?.citations[0]?.regions).toContainEqual(
    expect.objectContaining({ role: 'context', page: 1, text: 'Normal' }),
  )
})

it('keeps both names when the first one spans the break', async () => {
  const columns = [10, 65, 130, 205, 270]
  const start = drawn(
    columns,
    120,
    [
      ['Bank', ...head],
      ['West', 'P1', '10', '11'],
      ['', 'P2', '12', '13'],
      ['', 'P3', '14', '15'],
      ['', 'P4', '16', '17'],
    ],
    [
      [1, 0],
      [2, 0],
      [3, 0],
    ],
  )
  const end = drawn(
    columns,
    140,
    [
      ['', 'P5', '20', '21'],
      ['', 'P6', '22', '23'],
      ['East', 'P7', '24', '25'],
      ['', 'P8', '26', '27'],
    ],
    [
      [0, 0],
      [2, 0],
    ],
  )
  const lines = await ask(file(start, end), { each: 'Bank', page: 2 })
  expect(lines[0]).toMatchObject({ item: 'West > P5', value: 20, page: 2 })
  expect(lines[0]?.citations[0]?.regions).toContainEqual(
    expect.objectContaining({ role: 'label', page: 1, text: 'West' }),
  )
})

it('counts possible rows under a new title without taking their numbers', async () => {
  const other = { ...next, words: [...next.words, ['Table 2. Pressure', 10, 148] as const] }
  const lines = await ask(file(first, other))
  expect(lines.map((line) => line.value)).toEqual([10, 12, 14, undefined])
  expect(lines[3]?.notes.join(' ')).toContain('3 rows on page 2')
})

it('asks for a check when only the columns match', async () => {
  const end = drawn(x, 140, [
    ['B1', '101', '102'],
    ['B2', '103', '104'],
    ['B3', '105', '106'],
  ])
  const lines = await ask(file(first, end), { page: 2 })
  expect(lines.map((line) => line.state)).toEqual(['look', 'look', 'look'])
  expect(lines.at(-1)?.notes.join(' ')).toContain('same table')
})

it('uses the unit and the limit heading from the first page', async () => {
  const lines = report.slice(3, 6)
  expect(lines.map(({ value, max, within }) => [value, max, within])).toEqual([
    [20000, 21000, 'yes'],
    [23000, 22000, 'no'],
    [24000, 25000, 'yes'],
  ])
  const limit = lines[1]?.citations[1]
  expect(limit?.regions).toContainEqual(
    expect.objectContaining({ role: 'heading', page: 1, text: 'Limit (W)' }),
  )
  expect((await openCitation(JSON.stringify(limit), { file: input })).same).toBe('yes')
})

it('takes the name of a merged cell for all its rows without a warning', async () => {
  const columns = [10, 60, 130, 230]
  const merged = drawn(
    columns,
    160,
    [
      ['Class', 'Pump', 'Power (W)'],
      ['', 'P1', '10'],
      ['A', 'P2', '12'],
      ['', 'P3', '14'],
    ],
    [
      [1, 0],
      [2, 0],
    ],
  )
  const lines = await ask(file(merged))
  expect(lines.map(({ item, value, state }) => [item, value, state])).toEqual([
    ['P1', 10, 'yes'],
    ['P2', 12, 'yes'],
    ['P3', 14, 'yes'],
  ])
})

it('reads a page without a table that goes on only once for all questions', async () => {
  const text = [
    'The pump runs at full load.',
    'Clean the pump each week.',
    'Order spare parts here.',
  ]
  const prose = {
    words: text.map((words, i): readonly [string, number, number] => [words, 16, 130 - 14 * i]),
    lines: '',
  }
  const pages = Array.from({ length: 6 }, () => prose)
  const drawings = vi.spyOn(Paper.prototype, 'whole')
  const values = Object.fromEntries(
    ['Pump', 'Load', 'Parts'].map((row) => [row.toLowerCase(), { row }]),
  )
  try {
    const paper = file(...pages)
    for await (const { lines } of collect([{ name: 'manual.pdf', input: paper }], { values }))
      expect(lines.map(({ state }) => state)).not.toContain('yes')
    const count = drawings.mock.calls.length
    expect(count).toBeLessThanOrEqual(3 * pages.length)
  } finally {
    drawings.mockRestore()
  }
})

it('gives each row the same answer alone and in a batch, with separate crop bytes', async () => {
  const power = { each: 'row', page: 1, heading: 'Power (W)', unit: 'W' }
  const values = {
    power,
    limit: { ...power, heading: 'Limit (W)' },
    copy: { ...power, max: 11 },
    changed: { ...power, unit: 'mW', max: { heading: 'Limit (W)' } },
    near: { ...power, near: 'Full load' },
    other: { ...power, page: 2 },
    again: power,
  }
  const files = [
    {
      name: 'first.pdf',
      input: file(drawn(x, 110, [head, ['Alpha', '10', '11'], ['Beta', '12', '13']]), next),
    },
    {
      name: 'second.pdf',
      input: file(
        drawn(x, 110, [
          ['Pump', 'Output power (W)', 'Power limit (W)'],
          ['A', '23', '25'],
          ['B', '24', '26'],
        ]),
        next,
      ),
    },
  ]
  const read = async (questions: Record<string, JobValue>) => {
    const answers = []
    for await (const result of collect(files, { values: questions })) answers.push(result)
    return answers
  }
  const batch = await read(values)
  expect(batch[0]?.lines[0]).toMatchObject({ text: '10', state: 'yes' })
  expect(batch[1]?.lines[0]).toMatchObject({ text: '23', state: 'unclear' })
  for (const [name, question] of Object.entries(values)) {
    const single = await read({ [name]: question })
    for (const [i, answer] of single.entries()) {
      const many = batch[i]?.lines.filter((line) => line.name === name)
      expect(JSON.stringify(many)).toEqual(JSON.stringify(answer.lines))
    }
  }
  for (const { lines } of batch) {
    const original = lines[0]?.picture
    const copy = lines.find((line) => line.name === 'again')?.picture
    expect(original).toBeDefined()
    expect(copy?.bytes).not.toBe(original?.bytes)
    expect(copy?.toFile(0, 0)).toEqual(original?.toFile(0, 0))
  }
})

it('stops between repeated row questions and closes the document', async () => {
  const stop = new AbortController()
  const power = { each: 'row', heading: 'Power (W)' }
  const close = vi.spyOn(Paper.prototype, 'close')
  const text = Paper.prototype.text
  const read = vi.spyOn(Paper.prototype, 'text').mockImplementationOnce(function (
    this: Paper,
    page,
  ) {
    setTimeout(() => stop.abort('stop after one row question'))
    return text.call(this, page)
  })
  try {
    const answers = collect(
      [{ name: 'pumps.pdf', input: file(first) }],
      { values: { power, copy: power, third: power } },
      { signal: stop.signal },
    )
    await expect(answers.next()).rejects.toBe('stop after one row question')
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    read.mockRestore()
    close.mockRestore()
  }
})

it('draws identical strips once and keeps the place and bytes of each answer separate', async () => {
  const input = sheet(
    rowsOfWords([40, 174, 245, 314], 680, [
      ['Pump', '2024', '2023', '2022'],
      ['Alpha', '1010', '1111', '1201'],
      ['Beta', '1212', '1313', '1401'],
      ['Gamma', '1414', '1515', '1601'],
    ]),
  )
  const values = {
    first: { row: 'Alpha', heading: '2024' },
    second: { row: 'Alpha', heading: '2023' },
    other: { row: 'Beta', heading: '2024' },
    last: { row: 'Alpha', heading: '2022' },
  }
  const draw = vi.spyOn(Paper.prototype, 'draw')
  try {
    const { value } = await collect([{ name: 'pumps.pdf', input }], { values }).next()
    if (!value) throw new Error('Missing answers')
    expect(value.lines.map((line) => line.text)).toEqual(['1010', '1111', '1212', '1201'])
    const [a, b, other, last] = value.lines.map((line) => line.picture)
    expect(a).toBeDefined()
    expect(a?.place).not.toEqual(b?.place)
    expect(a?.bytes).toEqual(b?.bytes)
    expect(a?.bytes).not.toBe(b?.bytes)
    expect(last?.bytes).toEqual(a?.bytes)
    expect(other?.bytes).not.toEqual(a?.bytes)
    // The entire page and checks of individual words are separate drawings.
    expect(draw.mock.calls.filter(([, , area, exact]) => !exact && !('role' in area))).toHaveLength(
      2,
    )
  } finally {
    draw.mockRestore()
  }
})

it('keeps each Node picture and repeated row citation independent', async () => {
  const a = { row: 'P1', heading: 'Power (W)' }
  const rows = { each: 'row', heading: a.heading }
  const values = {
    a,
    again: a,
    other: { ...a, row: 'P2' },
    back: a,
    rows,
    repeat: rows,
    watts: { ...rows, unit: 'W' },
  }
  const result = await collectNode([{ name: 'pumps.pdf', input: file(first) }], { values }).next()
  if (result.done) throw new Error('Missing report')
  const line = (name: string) => result.value.lines.find((one) => one.name === name)
  const original = line('rows')?.citations[0]
  const repeat = line('repeat')?.citations[0]
  expect(repeat).toEqual(original)
  expect(repeat?.file).not.toBe(original?.file)
  expect(repeat).not.toBe(original)
  expect(repeat?.regions[0]).not.toBe(original?.regions[0])
  for (const [name, others] of [
    ['a', ['again', 'back']],
    ['rows', ['repeat', 'watts']],
  ] as const) {
    const picture = line(name)?.picture
    const citation = line(name)?.citations[0]
    if (!picture?.position[0] || !citation) throw new Error('Missing picture or citation')
    picture.bytes[0] = 0
    Reflect.set(picture.place, 'x', -1)
    Reflect.set(picture.position[0], 'x', 'edited')
    const nameBefore = citation.file.name
    Reflect.set(citation.file, 'name', 'edited.pdf')
    for (const other of others) {
      const answer = line(other)
      expect(answer?.picture?.bytes[0]).toBe(137)
      expect(answer?.picture?.place.x).not.toBe(-1)
      expect(answer?.picture?.position[0]?.x).not.toBe('edited')
      expect(answer?.citations[0]?.file.name).toBe(nameBefore)
    }
  }
})

it('shows the same rows and notes when several columns share the drawing of a page', async () => {
  const file = 'docs-astro/public/demo-data/app/cite/fans-1.pdf'
  const values = {
    noise: { each: 'Speed', heading: 'Noise (dB)' },
    power: { each: 'Speed', heading: 'Power (W)' },
  }
  const read = async (limited: boolean) => {
    const result = await collectNode([file], { values }, limited ? { limits: {} } : {}).next()
    if (result.done) throw new Error('Missing report')
    return result.value.lines.map(({ picture, ...line }) => {
      if (!picture) throw new Error('Missing row picture')
      const { toFile, fromFile, ...image } = picture
      const point = toFile(image.place.x, image.place.y)
      return { ...line, image, point, place: fromFile(point.x, point.y) }
    })
  }
  // Explicit limits keep the separate drawings and work budgets of each crop.
  const rows = await read(false)
  expect(rows).toHaveLength(12)
  expect(rows).toEqual(await read(true))
})
