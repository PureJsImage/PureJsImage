import { describe, expect, it } from 'vitest'
import type { Program } from '../src/blocks/index.ts'
import { openCitation } from '../src/cite/node.ts'
import { answersOf } from '../src/collect/file.ts'
import { checkedJob } from '../src/collect/job.ts'
import type { Job, JobValue } from '../src/collect/types.ts'
import { moved, stepsBetween } from '../src/collect/units.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { browserInput } from '../src/view/browser-input.ts'
import { asianSheet, drawn, line, sheet, sheets, type Written } from './helpers/cite.ts'
import { npyFile, npyPlane } from './helpers/engine-job.ts'
import { powerReport } from './helpers/merged-table.ts'

const page = (rows: readonly (readonly string[])[], more: readonly Written[] = [], mark = '') => {
  const table = drawn([72, 172, 272, 372, 472], 700, rows)
  return sheet([...table.words, ...more], `${table.lines} ${mark}`)
}
const report = page([
  ['Quantity', 'Limit', 'Measured', 'Unit'],
  ['Output power', '1000', '812', 'mW'],
  ['Idle power', '0.50', '0.51', 'W'],
  ['Current', '2,50', '1,250', 'A'],
  ['Gain', '3', '2.5', 'dBi'],
  ['Model', '', 'PX-7', ''],
])

async function ask(input: Uint8Array | string, values: Job['values'], options = {}) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
  const job = await checkedJob({ values })
  return answersOf({ name: 'a/one.pdf', host: browserInput(bytes) }, job, options)
}
/** The parts of a line that a test names. */
const short = ({ lines }: Awaited<ReturnType<typeof ask>>, ...keys: string[]) =>
  lines.map((line) =>
    Object.entries(line).flatMap(([key, value]) => (keys.includes(key) ? [value] : [])),
  )

describe('a job', () => {
  it('fails before a file is read, with the field and what to write there', async () => {
    const wrong: readonly (readonly [unknown, RegExp])[] = [
      [{}, /A job is \{ "values"/u],
      [{ values: {} }, /1 to 100 values/u],
      [{ values: { a: { row: 'x' } }, files: 1 }, /Unknown field of the job "files"/u],
      [{ values: { a: { rows: 'x' } } }, /^Value "a": Unknown field "rows"\. Valid fields: row,/u],
      [{ values: { a: {} } }, /^Value "a": It has no question\./u],
      [{ values: { a: 'power' } }, /^Value "a": Write a question/u],
      [{ values: { '../a': { row: 'x' } } }, /is no name for a value/u],
      [{ values: { a: { row: 'x' }, A: { row: 'y' } } }, /differ in more than case/u],
      [{ values: { a: { row: 'x', find: '3' } } }, /^Value "a": Set "find" for a value/u],
      [{ values: { a: { row: 'x', max: 3 } } }, /^Value "a": Set "unit" for a comparison/u],
      [{ values: { a: { row: 'x', unit: 'W', max: 'b' } } }, /"max" is "b", and no other value/u],
      [
        { values: { a: { row: 'x', unit: 'W', max: 'b' }, b: { row: 'y', unit: 'V' } } },
        /^Value "b": "V" cannot be converted to "W", because "a" is compared with it/u,
      ],
      [{ values: { a: { row: 'x', unit: 'W', min: 3, max: 2 } } }, /"min" is larger than "max"/u],
      [
        { values: { a: { ask: [{ row: 'x' }, { near: 'y' }] } } },
        /^Value "a": question 2: "near"/u,
      ],
      [{ values: { a: { ask: [{ row: 'x' }], heading: 'y' } } }, /Put "heading" into each one/u],
      [{ values: { a: { each: 'row', row: 'x' } } }, /Set "heading"/u],
      [{ values: { a: { each: 'object', measure: 'mean' } } }, /needs a program in "measure"/u],
      [
        { values: { a: { each: 'value', page: 2 } } },
        /^Value "a": "each": "value" takes every value/u,
      ],
      [{ values: { a: { each: 'value' } } }, /^Value "a": It has no question/u],
      [{ values: { a: { each: 'value', row: 'x', find: '3' } } }, /Leave out "find"/u],
      [
        { values: { a: { row: 'x', heading: 'y', unit: 'W', max: { heading: 'z' } } } },
        /Set "each" to "value"/u,
      ],
      [
        { values: { a: { each: 'value', row: 'x', unit: 'W', max: { row: 'z' } } } },
        /^Value "a": .*"heading": "Limit"/u,
      ],
    ]
    for (const [job, message] of wrong)
      await expect(checkedJob(job)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: expect.stringMatching(message),
      })
  })

  it('converts prefixes of a unit exactly, and nothing else', () => {
    const given = (value: number | string, from: string, to: string) => {
      const steps = stepsBetween(from, to)
      return steps === undefined ? undefined : moved(value, steps)
    }
    expect([
      given(812, 'mW', 'W'),
      given(0.1, 'W', 'mW'),
      given(2402.3, 'MHZ', 'GHz'),
      given(1.5e-7, 'F', 'nF'),
      given('12345678901234567890', 'B', 'B'),
      given(5, '\u03bcV', '\u00b5V'),
    ]).toEqual([0.812, 100, 2.4023, 150, '12345678901234567890', 5])
    expect([given(1, 'dBm', 'W'), given(1, 'MW', 'mw'), given(1, 'min', 'm')]).toEqual([
      undefined,
      undefined,
      undefined,
    ])
  })
})

describe('one file', () => {
  it('answers all questions, with units from another column and a comparison', async () => {
    const both = (row: string): Record<string, JobValue> => ({
      value: { row, heading: 'Measured', unit: 'W', max: 'limit' },
      limit: { row, heading: 'Limit', unit: 'W' },
    })
    const power = await ask(report, both('Output power'))
    expect(power.lines).toMatchObject([
      {
        file: 'a/one.pdf',
        name: 'value',
        state: 'yes',
        value: 0.812,
        unit: 'W',
        fileUnit: 'mW',
        text: '812',
        max: 1,
        within: 'yes',
        page: 1,
        row: 'Output power',
        heading: 'Measured',
        notes: [],
        citations: [{ value: { value: 812 } }, { heading: 'Unit' }],
      },
      { name: 'limit', state: 'yes', value: 1 },
    ])
    expect(power.sha256).toBe(power.lines[0]?.citations[0]?.file.sha256)
    expect(short(await ask(report, both('Idle power')), 'within', 'value')).toEqual([
      [0.51, 'no'],
      [0.5],
    ])
  })

  it('never compares a number that is not certain', async () => {
    const { lines } = await ask(report, {
      comma: { row: 'Current', heading: 'Measured', unit: 'A', max: 5 },
      other: { row: 'Gain', heading: 'Measured', unit: 'dBm', max: 5 },
      bare: { row: 'Gain', heading: 'Measured', unit: '1', max: 5 },
      loose: { row: 'Out. power', heading: 'Measured', unit: 'W', max: 0.5 },
      open: { row: 'Idle power', heading: 'Measured', unit: 'W', max: 'comma2' },
      comma2: { row: 'Current', heading: 'Limit', unit: 'W' },
    })
    expect(lines.map(({ state, value, within }) => [state, value, within])).toEqual([
      ['look', '1,250', undefined],
      ['look', 2.5, undefined],
      ['look', 2.5, undefined],
      ['look', 0.812, undefined],
      ['yes', 0.51, undefined],
      ['look', '2,50', undefined],
    ])
    expect(lines[1]?.notes).toEqual([
      'The file gives "dBi", and this cannot be converted to "dBm".',
    ])
    expect(lines[3]?.notes.at(-1)).toBe(
      'If these numbers are right, the value is outside its limit.',
    )
  })

  it('takes the first question with an answer, and says when none has one', async () => {
    const { lines } = await ask(report, {
      model: { ask: [{ row: 'Type' }, { row: 'Model', heading: 'Measured' }] },
      serial: { ask: [{ row: 'Serial number' }, { row: 'S/N' }] },
    })
    expect(lines).toMatchObject([
      { state: 'yes', value: 'PX-7', question: 2 },
      {
        state: 'no',
        notes: [/^Question 1: No table/u, /^Question 2: No table/u].map((text) =>
          expect.stringMatching(text),
        ),
      },
    ])
    expect(lines[1]).not.toHaveProperty('question')
  })

  it('keeps a file that does not open as one line, and the other values when one question fails', async () => {
    const values = { power: { row: 'Output power' }, gain: { find: '2.5' } }
    const broken = await ask('%PDF-1.7 nothing in here', values)
    expect(broken.lines).toMatchObject([
      { state: 'failed', notes: [expect.stringMatching(/PDF/u)] },
    ])
    expect(broken.lines[0]).not.toHaveProperty('name')
    const some = await ask(report, {
      ...values,
      colour: { page: 1, channel: 2, region: { x: 0, y: 0, width: 9, height: 9 } },
    })
    expect(some.lines.map(({ name, state }) => [name, state])).toEqual([
      ['power', 'unclear'],
      ['gain', 'yes'],
      ['colour', 'failed'],
    ])
    const late = await ask(report, values, { maxSeconds: 0 })
    expect(late.lines).toMatchObject([
      { state: 'failed', notes: [expect.stringMatching(/longer than 0 seconds/u)] },
    ])
  })

  it('gives one line for a file without bytes', async () => {
    const values = { power: { row: 'Output power' }, idle: { row: 'Idle power' } }
    expect(short(await ask(new Uint8Array(0), values), 'name', 'state', 'notes')).toEqual([
      ['failed', ['This file is empty. It has 0 bytes.']],
    ])
  })

  it('says when a list goes on in the next line', async () => {
    const list = page([
      ['Quantity', 'Result', 'Site', 'Class'],
      ['Models', 'PX-7, PX-8,', 'North', 'A'],
      ['Serial number', '17', 'North', 'A'],
    ])
    const answers = await ask(list, {
      models: { row: 'Models', heading: 'Result' },
      serial: { row: 'Serial number', heading: 'Result' },
    })
    expect(short(answers, 'state', 'value', 'notes')).toEqual([
      ['PX-7, PX-8,', 'look', [expect.stringMatching(/can go on in the next line/u)]],
      [17, 'yes', []],
    ])
  })

  it('gives one line for a scan, which says nothing about what is in it', async () => {
    const power = { row: 'Output power', unit: 'W' }
    const values = { power, idle: { ask: [{ row: 'Idle power' }, { find: '3.2 W' }] } }
    const { lines } = await ask(sheet([]), values)
    expect(lines).toEqual([
      {
        file: 'a/one.pdf',
        state: 'unclear',
        notes: [expect.stringMatching(/has stored words/u)],
        citations: [],
      },
    ])
    const mixed = await ask(sheet([]), { ...values, bad: { ...power, page: 9 } })
    expect(mixed.lines).toEqual([
      ...lines,
      expect.objectContaining({ name: 'bad', state: 'failed' }),
    ])
    // A part of it can still be cited.
    const region = { x: 10, y: 10, width: 40, height: 20 }
    const part = await ask(sheet([]), { ...values, part: { page: 1, region } })
    expect(short(part, 'name', 'state')).toEqual([
      ['power', 'unclear'],
      ['idle', 'unclear'],
      ['part', expect.any(String)],
    ])
  })

  it('does not call a file a scan when its words cannot be read', async () => {
    // The page draws a text whose end is missing.
    const { lines } = await ask(sheet([['Part: AX-17 (new', 70, 700]]), {
      part: { row: 'Part' },
      all: { heading: 'Part', each: 'Name' },
    })
    expect(lines.map(({ name, state }) => [name, state])).toEqual([
      ['part', 'unclear'],
      ['all', 'unclear'],
    ])
    for (const { notes } of lines) expect(notes.join()).toContain('could not be read')
  })

  it('stops when the caller does', async () => {
    const stopped = ask(report, { a: { row: 'Model' } }, { signal: AbortSignal.abort('enough') })
    await expect(stopped).rejects.toBe('enough')
  })
})

it('gives a line for each object of measured data', async () => {
  // Three bright squares of different sizes.
  const values = Float32Array.from({ length: 40 * 12 }, (_, i) => {
    const [x, y] = [i % 40, Math.floor(i / 40)]
    const [square, inside] = [Math.floor(x / 12), x % 12]
    return square < 3 && inside >= 2 && y >= 2 && inside < 5 + square && y < 5 + square ? 9 : 1
  })
  const input = encodeGsf({ width: 40, height: 12, values })
  const steps = [{ threshold: { above: 5 } }, { objects: {} }]
  const measure: Program = { version: 1, steps }
  const { lines } = await ask(input, {
    area: { measure, each: 'object', column: 'area', unit: 'pixel²', min: 10 },
    mean: { region: { x: 2, y: 2, width: 2, height: 2 }, measure: 'mean', unit: '1' },
  })
  expect(lines.map(({ item, state, value, within }) => [item, state, value, within])).toEqual([
    ['1', 'yes', 9, 'no'],
    ['2', 'yes', 16, 'yes'],
    ['3', 'yes', 25, 'yes'],
    [undefined, 'yes', 9, undefined],
  ])
  expect(lines[2]?.citations[0]?.value).toMatchObject({ kind: 'table', object: 3 })
})

describe('each row', () => {
  // The last number has a line through it.
  const crossed = (stroke: string) =>
    page(
      [
        ['Fan', 'Site', 'Power (W)', 'Limit (W)'],
        ['F-1', 'North', '41.5', '45.0'],
        ['F-2', 'South', '46.1', '45.0'],
        ['F-3', 'East', '', '50.0'],
        ['F-4', 'West', '40.0', '45.0'],
      ],
      [['Table 1. Fans at full speed', 72, 712]],
      stroke,
    )
  const fans = crossed(line(276, 609, 300, 609))

  it('has a line for each name below a heading, and compares within a row', async () => {
    const answers = await ask(fans, {
      power: { each: 'Fan', heading: 'Power', unit: 'W', max: 'limit' },
      limit: { each: 'Fan', heading: 'Limit', unit: 'W' },
    })
    const power = answers.lines.filter(({ name }) => name === 'power')
    expect(power.map(({ item, state, value, within }) => [item, state, value, within])).toEqual([
      ['F-1', 'yes', 41.5, 'yes'],
      ['F-2', 'yes', 46.1, 'no'],
      ['F-3', 'look', undefined, undefined],
      ['F-4', 'unclear', undefined, undefined],
    ])
    expect(power[2]?.notes[0]).toMatch(/^This cell is empty/u)
    expect(power[0]?.citations[0]).toMatchObject({
      row: ['F-1', 'North'],
      heading: ['Power'],
    })
  })

  it('says once that a slanted line runs through a number', async () => {
    const { lines } = await ask(crossed(line(274, 604, 302, 616)), {
      power: { each: 'Fan', heading: 'Power (W)', unit: 'W' },
    })
    expect(lines.map(({ state }) => state)).toEqual(['yes', 'yes', 'look', 'unclear'])
    expect(lines[3]?.notes.join(' ').match(/A line runs through it/gu)).toHaveLength(1)
  })

  it('says when no heading names the rows', async () => {
    const { lines } = await ask(fans, {
      power: { each: 'row', heading: 'Power', unit: 'W' },
      wrong: { each: 'Pump', heading: 'Power', unit: 'W' },
      none: { each: 'Fan', heading: 'Noise' },
    })
    expect(
      lines.filter(({ name }) => name === 'power').map(({ item, state }) => [item, state]),
    ).toEqual([
      ['F-1 > North', 'yes'],
      ['F-2 > South', 'yes'],
      ['F-3 > East', 'look'],
      ['F-4 > West', 'unclear'],
    ])
    expect(lines.find(({ name }) => name === 'wrong')?.notes).toContain(
      'No name was found under "Pump" in the line of this value.',
    )
    expect(lines.at(-1)).toMatchObject({ name: 'none', state: 'no' })
  })

  it('takes one value from each row, under the closest heading', async () => {
    const answer = async (heading: string, each = 'row') => {
      const table = drawn([72, 172, 272, 422], 700, [
        ['Device', heading, 'Power limit (W)'],
        ['Alpha', '12', '60'],
        ['Beta', '17', '40'],
      ])
      const power = { each, heading: 'Power (W)', unit: 'W', max: 30 }
      return ask(sheets([table]), { power })
    }
    const right = await answer('Power (W)')
    expect(right.lines).toMatchObject([
      { item: 'Alpha', state: 'yes', value: 12, within: 'yes' },
      { item: 'Beta', state: 'yes', value: 17, within: 'yes' },
    ])
    const two = await answer('Output power (W)')
    expect(two.lines.map(({ state }) => state)).toEqual(Array(4).fill('unclear'))
    expect(two.lines[0]?.notes[0]).toContain(
      'Several columns fit in this row: "Output power (W)", "Power limit (W)".',
    )
    const other = await answer('Speed (rpm)')
    expect(short(other, 'state', 'value', 'within')).toEqual([
      [60, 'look'],
      [40, 'look'],
    ])
    expect(other.lines[0]?.notes[0]).toContain('The column is called "Power limit (W)" in the file')
    const all = await answer('Power (W)', 'value')
    expect(all.lines).toMatchObject([
      { item: 'Alpha', value: 12, state: 'yes' },
      { item: 'Alpha', value: 60, state: 'look' },
      { item: 'Beta', value: 17, state: 'yes' },
      { item: 'Beta', value: 40, state: 'look' },
    ])
    expect(all.lines[1]?.notes[0]).toContain('The column is called "Power limit (W)"')
    expect(all.lines[0]?.picture?.bytes).toEqual(right.lines[0]?.picture?.bytes)
    expect(all.lines[0]?.citations).toEqual(right.lines[0]?.citations)
  })

  it('does not take a phase for a unit', async () => {
    const table = drawn([72, 172, 272, 372], 700, [
      ['Fan', 'Phase', 'Current (mA)'],
      ['Alpha', 'A', '20'],
      ['Beta', 'B', '12'],
    ])
    const current = { each: 'Fan', heading: 'Current (mA)', unit: 'mA' }
    const { lines } = await ask(
      sheets([{ ...table, words: [...table.words, ['Table 1. Currents', 72, 712]] }]),
      { current },
    )
    expect(lines.map(({ state, value }) => [state, value])).toEqual([
      ['yes', 20],
      ['yes', 12],
    ])
  })

  it('does not compare with a limit of another name', async () => {
    const table = drawn([72, 172, 272, 422], 700, [
      ['Fan', 'Power (W)', 'Lower limit (W)'],
      ['A', '12', '10'],
      ['B', '9', '10'],
    ])
    for (const each of ['row', 'value', 'Fan']) {
      const power = { each, heading: 'Power (W)', unit: 'W', max: { heading: 'Limit' } }
      const { lines } = await ask(sheets([table]), { power })
      expect(lines.map(({ state, within }) => [state, within])).toEqual([
        ['look', undefined],
        ['look', undefined],
      ])
    }
  })

  it('says that rows without headings on the next page are not in the answer', async () => {
    const x = [72, 172, 272, 372]
    const first = drawn(x, 700, [
      ['Pump', 'Power (W)', 'Flow (l/min)'],
      ['P-1', '71.4', '41'],
      ['P-2', '93.8', '37'],
    ])
    const rest = drawn(x, 740, [
      ['P-3', '96.2', '55'],
      ['P-4', '-', '39'],
    ])
    const other = drawn(x, 740, [
      ['Pump', 'Noise (dB)', 'Class'],
      ['P-1', '41.0', 'A'],
    ])
    const values = { power: { each: 'Pump', heading: 'Power', unit: 'W' } }
    const { lines } = await ask(sheets([first, rest, other]), values)
    expect(lines.map(({ item, state }) => [item, state])).toEqual([
      ['P-1', 'yes'],
      ['P-2', 'yes'],
      [undefined, 'unclear'],
    ])
    expect(lines[2]?.notes[0]).toContain('2 rows on page 2 from "P-3" to "P-4".')
    expect((await ask(sheets([first, other]), values)).lines).toHaveLength(2)
  })

  it('adds the group to a name that several rows have', async () => {
    const file = page([
      ['Speed', 'Noise (dB)', 'Power (W)'],
      ['Fan A', '', ''],
      ['Low', '31.5', '12.6'],
      ['High', '44.7', '23.4'],
      ['Fan B', '', ''],
      ['Low', '33.1', '14.2'],
      ['Turbo', '51.0', '33.0'],
    ])
    const answers = await ask(file, { power: { each: 'Speed', heading: 'Power', unit: 'W' } })
    expect(answers.lines.map(({ item, value }) => [item, value])).toEqual([
      ['Fan A > Low', 12.6],
      ['High', 23.4],
      ['Fan B > Low', 14.2],
      ['Turbo', 33],
    ])
  })

  /** Names and limits in the middle of their rows, with a note below the table. */
  const grouped = (
    groups: readonly (readonly [string, string, readonly (readonly string[])[]])[],
    hasLines: boolean,
  ) => {
    const x = [72, 190, 260, 330, 400] as const
    const words: Written[] = ['Test', 'Load', 'Unit 1', 'Unit 2', 'Limit'].map((text, i) => [
      text,
      x[i] ?? 0,
      700,
    ])
    const lines = [line(68, 694, 460, 694)]
    let y = 694
    for (const [name, limit, rows] of groups) {
      const middle = y - 9 * rows.length - 4
      words.push([name, x[0], middle], [limit, x[4], middle])
      for (const row of rows) {
        for (const [i, text] of row.entries()) if (text) words.push([text, x[i + 1] ?? 0, y - 13])
        y -= 18
      }
      if (hasLines) lines.push(line(68, y, 460, y))
    }
    words.push(['1 Measured with the short cable.', x[0], y - 16, 8])
    return sheet(words, lines.join(' '))
  }
  const perLoad: Job['values'] = { load: { each: 'Test', heading: 'Unit 2' } }

  it('gives a row of a name over several rows its second name too', async () => {
    const weight = [
      ['No load', '43.7', '8.11'],
      ['Full load', '312', '606'],
    ]
    const noise = [
      ['Overload', '966', '354'],
      ['No load', '34.9', '208'],
      ['Full load', '6.41', ''],
    ]
    const file = grouped(
      [
        ['Weight (kg)', '491', weight],
        ['Noise level (dBA)', '78.9', noise],
      ],
      true,
    )
    const { lines } = await ask(file, perLoad)
    expect(lines.map(({ item, text = '' }) => [item, text])).toEqual([
      ['Weight (kg) > No load', '8.11'],
      ['Weight (kg) > Full load', '606'],
      ['Noise level (dBA) > Overload', '354'],
      ['Noise level (dBA) > No load', '208'],
      ['Noise level (dBA) > Full load', ''],
    ])
    expect(lines.at(-1)).toMatchObject({ state: 'look', notes: [expect.stringMatching(/empty/u)] })
  })

  it('never takes the value of another column for an empty cell', async () => {
    const pair = (one: string, two: string) => [
      ['No load', '118', one],
      ['Half load', '164', two],
    ]
    const file = grouped(
      [
        ['Weight (kg)', '376', pair('5977', '9125')],
        ['Noise level (dBA)', '781', pair('2732', '6090')],
        ['Temperature (C)', '167', pair('9034', '')],
      ],
      false,
    )
    const { lines } = await ask(file, perLoad)
    expect(lines.map(({ text = '' }) => text)).not.toContain('167')
    // Without lines between them nothing is certain about the names.
    expect(lines.filter(({ state }) => state === 'yes')).toEqual([])
  })

  it('takes a unit between the name and the numbers for a unit', async () => {
    const cells = [
      ['Test', 'Unit', 'Limit', 'Measured'],
      ['Input current', 'A', '23.5', '3.09'],
      ['Standby power', 'mW', '500', '492'],
      ['Output power', 'W', '50', '67.7'],
    ]
    const { words } = drawn([72, 172, 222, 282, 362], 700, cells)
    for (const file of [page(cells), sheet(words, line(72, 682, 362, 682))]) {
      const { lines } = await ask(file, {
        standby: { row: 'Standby power', heading: 'Measured', unit: 'W', max: 'limit' },
        limit: { row: 'Standby power', heading: 'Limit', unit: 'W' },
        all: { each: 'Test', heading: 'Measured', unit: 'W' },
      })
      expect(
        lines.map(({ item, state, value, fileUnit, within }) => [
          item,
          state,
          value,
          fileUnit,
          within,
        ]),
      ).toEqual([
        [undefined, 'yes', 0.492, 'mW', 'yes'],
        [undefined, 'yes', 0.5, 'mW', undefined],
        ['Input current', 'look', 3.09, 'A', undefined],
        ['Standby power', 'yes', 0.492, 'mW', undefined],
        ['Output power', 'yes', 67.7, 'W', undefined],
      ])
    }
  })

  it('tries other headings over the names first, and then takes the rows without one', async () => {
    const pump = { each: 'Pump', heading: 'Power' }
    const { lines } = await ask(fans, {
      power: { ask: [pump, { each: 'Fan', heading: 'Power' }], unit: 'W' },
    })
    expect(lines.map(({ item, state, question }) => [item, state, question])).toEqual([
      ['F-1', 'yes', 2],
      ['F-2', 'yes', 2],
      ['F-3', 'look', 2],
      ['F-4', 'unclear', 2],
    ])
    // The one beside the list is for all questions without one.
    const both: JobValue = { each: 'Fan', unit: 'W', ask: [pump, { heading: 'Limit' }] }
    expect((await ask(fans, { limit: both })).lines[0]).toMatchObject({ value: 45, question: 2 })
    const none = await ask(fans, { power: { ...both, ask: [pump] } })
    expect(none.lines[0]).toMatchObject({ state: 'look', value: 41.5 })
  })

  it('takes the table that "near" describes', async () => {
    const one = drawn([72, 172, 272], 700, [
      ['Mode', 'Power (W)'],
      ['Idle', '1.5'],
    ])
    const two = drawn([72, 172, 272], 500, [
      ['Mode', 'Power (W)'],
      ['Idle', '2.5'],
    ])
    const file = sheet(
      [...one.words, ['Table 1. At 230 V', 72, 710], ...two.words, ['Table 2. At 115 V', 72, 510]],
      `${one.lines} ${two.lines}`,
    )
    const values = { power: { each: 'Mode', heading: 'Power', unit: 'W' } }
    expect(short(await ask(file, values), 'value', 'notes')).toEqual([
      [1.5, ['Several rows are called "Idle".']],
      [2.5, ['Several rows are called "Idle".']],
    ])
    const near = { power: { ...values.power, near: '115 V' } }
    expect(short(await ask(file, near), 'value', 'state')).toEqual([[2.5, 'yes']])
  })

  it('does not take a value whose title has another number than "near"', async () => {
    const at = (top: number, volts: number, heading: string, power: string) => {
      const { words, lines } = drawn([72, 172, 272], top, [
        ['Mode', heading],
        ['Idle', power],
        ['Off', '0'],
      ])
      return { words: [...words, [`Table 1. At ${volts} V`, 72, top + 10] as const], lines }
    }
    const first = at(700, 230, 'Power (W)', '1.5')
    const file = sheets([first, at(700, 115, 'Reading (W)', '8.5')])
    const names = [{ row: 'Idle' }, { each: 'row' }, { each: 'Mode' }]
    for (const name of names) {
      const one = { ...name, heading: 'Power (W)', near: '115 V' }
      const both = [one, { ...one, heading: 'Reading (W)' }]
      const right = await ask(file, { idle: { ask: both, unit: 'W', max: 3 } })
      expect(right.lines[0]).toMatchObject({ state: 'yes', value: 8.5, within: 'no' })
      const wrong = await ask(sheets([first]), { idle: { ...one, unit: 'W', max: 3 } })
      expect(wrong.lines[0]?.state).toBe('unclear')
      expect(wrong.lines[0]?.notes.join(' ')).toMatch(/"115/u)
    }
    const found = await ask(sheets([first]), { idle: { find: '1.5', near: '115 V' } })
    expect(found.lines[0]?.state).toBe('unclear')
  })
})

describe('conditions of "near" with a sign and a unit', () => {
  const speeds = ['1200', '1300', '1350']
  /** One table for each title. The first value of the last table is 8.5. */
  const titled = (...titles: readonly string[]) => {
    const tables = titles.map((title, i) => {
      const top = 700 - 170 * i
      const powers = i === titles.length - 1 ? ['8.5', '9.1', '7.7'] : ['1.5', '2.5', '3.5']
      const { words, lines } = drawn([42, 142, 242, 342], top, [
        ['Fan', 'Power (W)', 'Speed (rpm)'],
        ...['Alpha', 'Beta', 'Gamma'].map((fan, j) => [fan, powers[j] ?? '', speeds[j] ?? '']),
      ])
      return { words: [...words, [title, 42, top + 24] as const], lines }
    })
    return sheets([
      {
        words: tables.flatMap(({ words }) => words),
        lines: tables.map(({ lines }) => lines).join(' '),
      },
    ])
  }
  const named = [{ row: 'Alpha' }, { each: 'Fan' }, { each: 'row' }].map((name) => ({
    ...name,
    heading: 'Power (W)',
  }))
  const modes: readonly JobValue[] = [{ find: '8.5' }, ...named]
  const answers = async (file: Uint8Array, near: string, all = modes) => {
    const states: unknown[] = []
    for (const mode of all) {
      const [first] = (await ask(file, { power: { ...mode, near } })).lines
      states.push([first?.state, first?.value])
    }
    return states
  }

  it.each([
    ['-20 °C', 'at 20 °C'],
    ['20 °C', 'at -20 °C'],
    ['\u221215 V', 'at +15 V'],
    ['115 V', 'at 230 V and 115 Hz'],
    ['115 V', '115. At 230 V'],
    ['230 V DC', 'at 230 V AC'],
    ['230 V DC', 'at 230 V'],
    ['115 V', 'at 115 mV'],
    ['5 mW', 'at 5 MW'],
    ['115 V', 'at 100-115 V'],
    ['5 V', 'below 5 V'],
    ['with filter', 'without filter'],
  ])('does not take %j for a table %j', async (near, title) => {
    const file = titled(`Table 1. Fan power ${title}`)
    expect(await answers(file, near)).toEqual(modes.map(() => ['unclear', undefined]))
  })

  it.each([
    ['\u221220 °C', 'at -20 °C'],
    ['minus 20 degrees C', 'at -20 °C'],
    ['+15 V', 'at 15 V'],
    ['115 VAC', 'at 115 V a.c.'],
    ['115 volts, 60 Hz', 'at 115V/60 Hz'],
    ['100 to 240 V', 'at 100-240 V'],
    ['1000 V', 'at 1,000 V'],
    ['802.11 b', 'in mode 802.11b'],
  ])('takes %j for a table %j', async (near, title) => {
    const file = titled(`Table 1. Fan power ${title}`)
    expect(await answers(file, near)).toEqual(modes.map(() => ['yes', 8.5]))
  })

  it.each([
    ['-20 °C', 'at 20 °C', 'at -20 °C'],
    ['115 V', 'at 230 V and 115 Hz', 'at 115 V and 60 Hz'],
    ['230 VDC', 'at 230 V AC', 'at 230 V DC'],
  ])('chooses the table for %j after one %j', async (near, other, right) => {
    const file = titled(`Table 1. Fan power ${other}`, `Table 2. Fan power ${right}`)
    expect(await answers(file, near, named)).toEqual(named.map(() => ['yes', 8.5]))
  })

  it('asks to look when a title or a sentence has another amount of the same kind', async () => {
    const both = titled('Table 1. Fan power at 115 V and 230 V')
    expect(await answers(both, '115 V')).toEqual(modes.map(() => ['look', 8.5]))
    const text = sheet([['The fan used 8.5 W at 115 V and 9.1 W at 230 V.', 60, 700]])
    const [line] = (await ask(text, { power: { find: '8.5', near: '230 V' } })).lines
    expect(line).toMatchObject({
      state: 'look',
      notes: ['These other conditions stand here too: "115 V".'],
    })
  })

  it('reads the unit of a condition from the heading over its number', async () => {
    const { words, lines } = drawn([42, 122, 222, 322, 422], 700, [
      ['Fan', 'Power (W)', 'Supply (V)', 'Frequency (Hz)'],
      ['Alpha', '8.5', '115', '60'],
      ['Beta', '9.1', '230', '115'],
      ['Gamma', '7.7', '230', '50'],
    ])
    const file = sheets([{ words: [...words, ['Table 1. Fans', 42, 724]], lines }])
    for (const [find, near, state] of [
      ['8.5', '115 V', 'yes'],
      ['8.5', '115 Hz', 'unclear'],
      ['9.1', '115 Hz', 'yes'],
      ['9.1', '115 V', 'unclear'],
    ] as const)
      expect((await ask(file, { power: { find, near } })).lines[0]).toMatchObject({ state })
  })
})

it('matches limits by name when two tables put their rows in different orders', async () => {
  const first = drawn([40, 110, 180], 700, [
    ['Fan', 'Power (W)'],
    ['Alpha', '45'],
    ['Beta', '26'],
  ])
  const second = drawn([300, 380, 460], 700, [
    ['Fan', 'Limit (W)'],
    ['Beta', '20'],
    ['Alpha', '30'],
  ])
  const values = {
    power: { each: 'Fan', heading: 'Power', unit: 'W', max: 'cap' },
    cap: { each: 'Fan', heading: 'Limit', unit: 'W' },
  }
  const { lines } = await ask(
    sheet([...first.words, ...second.words], `${first.lines} ${second.lines}`),
    values,
  )
  expect(lines.slice(0, 2)).toMatchObject([
    { item: 'Alpha', max: 30 },
    { item: 'Beta', max: 20 },
  ])
  const twice = await ask(sheets([first, second, second]), values)
  expect(twice.lines[0]?.state).toBe('look')
  expect(twice.lines[0]?.within).toBeUndefined()
})

it('compares every row with one limit that the job names by its own place', async () => {
  const fans = drawn([40, 110, 180], 700, [
    ['Fan', 'Power (W)'],
    ['Alpha', '45'],
    ['Beta', '26'],
  ])
  const limit = drawn([300, 420, 500], 700, [
    ['Limits', 'Value (W)'],
    ['Highest power', '30'],
    ['Lowest power', '3'],
  ])
  const { lines } = await ask(
    sheet([...fans.words, ...limit.words], `${fans.lines} ${limit.lines}`),
    {
      power: { each: 'Fan', heading: 'Power', unit: 'W', max: 'cap' },
      cap: { row: 'Highest power', heading: 'Value', unit: 'W' },
    },
  )
  const [alpha, beta] = lines
  expect([alpha?.max, beta?.max]).toEqual([30, 30])
  expect(alpha?.notes.join(' ')).toContain('outside its limit')
  expect(beta?.notes.join(' ')).not.toContain('outside its limit')
})

it('compares exact integer samples and extrema above 2^53', async () => {
  const data = npyFile(3, new BigInt64Array([9007199254740993n, 9007199254740992n, 0n]))
  const sample = { ...npyPlane, unit: '1' }
  const { lines } = await ask(data, {
    p: { ...sample, point: { x: 0, y: 0 }, max: 'cap' },
    cap: { ...sample, point: { x: 1, y: 0 } },
    top: { ...sample, measure: 'maximum', max: 'cap' },
  })
  expect(lines.map((l) => l.within)).toEqual(['no', undefined, 'no'])

  const one = { ...sample, point: { x: 0, y: 0 } }
  const text = await ask(data, {
    low: { ...one, min: '9007199254740994' },
    same: { ...one, min: '9007199254740993', max: '9007199254740993' },
    high: { ...one, max: '9007199254740992' },
  })
  expect(text.lines.map((l) => l.within)).toEqual(['no', 'yes', 'no'])
  expect(text.lines[0]?.min).toBe('9007199254740994')
  // A number of a job file is rounded before anyone can read its digits.
  for (const limit of [{ min: 2 ** 53 }, { max: -(2 ** 53) }, { max: 1e20 }])
    await expect(ask(data, { p: { ...one, ...limit } })).rejects.toThrow('Write it in quotes')
  await expect(
    ask(data, { p: { ...one, min: '9007199254740993', max: '9007199254740992' } }),
  ).rejects.toThrow('"min" is larger than "max"')
})

it.each([
  ['1e300 TW', '1e312'],
  ['1e-320 pW', '1e-332'],
])('keeps %s as decimal text when watts are out of range', async (text, exact) => {
  const { lines } = await ask(
    page([
      ['Fan', 'Power', 'Limit'],
      ['Alpha', text, '0 W'],
      ['Beta', '0.1 mW', '0.0001 W'],
    ]),
    {
      p: { each: 'Fan', heading: 'Power', unit: 'W', max: 'cap' },
      cap: { each: 'Fan', heading: 'Limit', unit: 'W' },
    },
  )
  expect(lines[0]).toMatchObject({ state: 'look', value: exact })
  expect(lines[0]?.within).toBeUndefined()
  expect(lines[1]).toMatchObject({ value: 0.0001, within: 'yes' })
})

describe('the words that support a reading', () => {
  const read = async (heading: string, unit: string, stroke = '', title = '', cell = '') => {
    const file = page(
      [
        ['Fan', heading, 'Unit', 'Limit'],
        ['Alpha', '45', cell, '30'],
        ['Beta', '16', cell, '20'],
      ],
      title ? [[title, 72, 712]] : [],
      stroke,
    )
    return (await ask(file, { p: { each: 'Fan', heading, unit, max: 30 } })).lines[0]
  }
  it('checks the unit column even when the heading has a unit', async () => {
    const row = await read('Power (mW)', 'W', '', '', 'W')
    expect(row?.notes.join(' ')).toMatch(/units disagree/u)
    expect(row?.within).toBeUndefined()
  })
  it.each(['Units', 'Unit(s)', 'UOM', 'Dimension'])('checks the units below "%s"', async (name) => {
    const answer = async (heading: string) => {
      const rows = [
        ['Fan', heading, name],
        ['Alpha', '20', 'mW'],
        ['Beta', '12', 'mW'],
      ]
      const file = page(rows, [['Table 1. Power of the fans', 72, 712]])
      const { lines } = await ask(file, { p: { each: 'row', heading, unit: 'W', max: 1 } })
      return lines[0]
    }
    const row = await answer('Power (W)')
    expect(row).toMatchObject({ state: 'look', value: '20' })
    expect(row?.within).toBeUndefined()
    expect(row?.notes.join(' ')).toContain('The units disagree.')
    if (name !== 'Dimension')
      expect(await answer('Power')).toMatchObject({ state: 'yes', value: 0.02, within: 'yes' })
  })
  it('checks a slash that leaves through the top and bottom of a value', async () => {
    expect(
      (await read('Power (W)', 'W', `1.5 w ${line(177, 661, 190, 678)}`))?.notes.join(' '),
    ).toContain('crossed out')
  })
  it.each([
    ['row', 74, 669, 108],
    ['heading', 175, 689, 226],
  ] as const)('checks a crossed out %s', async (_, x, y, end) => {
    expect((await read('Power (W)', 'W', line(x, y, end, y)))?.notes.join(' ')).toContain(
      'crossed out',
    )
  })
  it('keeps the warning and citation of a crossed out unit', async () => {
    const row = await read('Power', 'W', line(275, 669, 295, 669), '', 'mW')
    expect(row?.notes.join(' ')).toContain('crossed out')
    expect(row?.citations).toHaveLength(2)
    expect(row?.within).toBeUndefined()
  })
  it('does not treat a model letter as a current', async () => {
    expect(
      (await read('Model (A)', 'A', '', 'Table 1. Serial numbers by model'))?.notes.join(' '),
    ).toContain('part of a name')
  })
  it('checks the title before accepting a plain number', async () => {
    expect((await read('Power', '1', '', 'Table 1. Power in W'))?.notes.join(' ')).toContain(
      'no unit',
    )
  })
  it('checks the unit of a temperature difference', async () => {
    const table = drawn([72, 172, 272], 700, [
      ['Fan', 'Rise (Ｄ°C)'],
      ['Alpha', '45'],
      ['Beta', '16'],
    ])
    const file = asianSheet(table.words, table.lines)
    const bytes = Buffer.from(file)
    // Map the fullwidth D in the test font to Greek delta.
    bytes.write('0394', bytes.indexOf('ff24'))
    const { lines } = await ask(bytes, { p: { each: 'Fan', heading: 'Rise', unit: '1', max: 30 } })
    expect(lines[0]?.notes.join(' ')).toContain('Δ°C')
    expect(lines[0]?.within).toBeUndefined()
  })
  it('reads rows under vertical headings', async () => {
    const table = drawn([72, 172, 272, 372], 700, [
      ['Alpha', '45', '30'],
      ['Beta', '16', '20'],
      ['Gamma', '12', '15'],
    ])
    const headings = ['Fan', 'Power (W)', 'Limit (W)'].map((text, i) => {
      const x = 72 + i * 100
      return `${line(x, 700, x, 780)} BT /F 10 Tf 0 1 -1 0 ${x + 50} 706 Tm (${text}) Tj ET`
    })
    const file = sheet(table.words, [table.lines, ...headings, line(372, 700, 372, 780)].join(' '))
    const { lines } = await ask(file, {
      p: { each: 'Fan', heading: 'Power (W)', unit: 'W', max: 30 },
    })
    expect(lines.map((l) => l.value)).toEqual([45, 16, 12])
  })
})

it('does not compare different named columns of one row', async () => {
  const { lines } = await ask(
    page([
      ['Fan', 'East (W)', 'West (W)', 'Note'],
      ['Alpha', '45', '30', 'ok'],
      ['Beta', '16', '20', 'ok'],
    ]),
    {
      power: { each: 'Fan', heading: 'East', unit: 'W', max: 'cap' },
      cap: { each: 'Fan', heading: 'West', unit: 'W' },
    },
  )
  expect(lines[0]?.within).toBeUndefined()
  expect(lines[0]?.notes.join(' ')).toContain('row and column names')
})

it('does not choose between two values in a drawn cell', async () => {
  const file = page(
    [
      ['Fan', 'Power (W)', 'Limit (W)', 'Site'],
      ['Alpha', '45', '30', 'West'],
      ['Beta', '16', '20', 'East'],
    ],
    [['27', 240, 666]],
  )
  const { lines } = await ask(file, {
    power: { each: 'Fan', heading: 'Power', unit: 'W', max: 30 },
  })
  expect(lines[0]?.within).toBeUndefined()
  expect(lines[0]?.notes.join(' ')).toContain('Several values')
})

describe('every value', () => {
  const standby = { row: 'Standby power', each: 'value', unit: 'mW', max: { heading: 'Limit' } }
  const parts = ['item', 'text', 'value', 'unit', 'state', 'max', 'within']

  it('has a line for each reading of a row with the limit of a merged cell', async () => {
    const answers = await ask(powerReport(), { standby })
    expect(short(answers, ...parts)).toEqual([
      ['Standby power > No load', '412', 412, 'mW', 'yes', 500, 'yes'],
      ['Standby power > No load', '433', 433, 'mW', 'yes', 500, 'yes'],
      ['Standby power > No load', '398', 398, 'mW', 'yes', 500, 'yes'],
      ['Standby power > Half load', '455', 455, 'mW', 'yes', 500, 'yes'],
      ['Standby power > Half load', '512', 512, 'mW', 'yes', 500, 'no'],
      // A dash and an empty cell are no reading, and they do not vanish.
      ['Standby power > Half load', '-', '-', 'look', 500],
      ['Standby power > Full load', 'look'],
      ['Standby power > Full load', '487', 487, 'mW', 'yes', 500, 'yes'],
      ['Standby power > Full load', '530', 530, 'mW', 'yes', 500, 'no'],
    ])
    const over = answers.lines.find(({ text }) => text === '512')
    expect(over).toMatchObject({ page: 1, heading: 'Measured (mW) > Unit 2' })
    // The second citation is the place of the limit. Both lead back to their cells.
    expect(over?.citations.map(({ value }) => value?.value)).toEqual([512, 500])
    expect(over?.picture?.bytes.length).toBeGreaterThan(100)
    for (const citation of over?.citations ?? [])
      expect(await openCitation(citation, { file: powerReport() })).toMatchObject({ same: 'yes' })
  })

  it('takes only the columns with a heading, and converts the unit', async () => {
    const values = { one: { ...standby, heading: 'Unit 2', unit: 'W' } }
    expect(short(await ask(powerReport(), values), 'text', 'value', 'max', 'within')).toEqual([
      ['433', 0.433, 0.5, 'yes'],
      ['512', 0.512, 0.5, 'no'],
      ['487', 0.487, 0.5, 'yes'],
    ])
  })

  it('leaves a line open when its limit is missing or has two numbers', async () => {
    const limited = (limit: string) =>
      page([
        ['Test', 'Unit 1 (W)', 'Unit 2 (W)', 'Limit (W)'],
        ['Idle power', '0.31', '0.62', limit],
        ['Peak power', '3.1', '3.2', '4.0'],
        ['Mean power', '2.1', '2.2', '3.0'],
      ])
    const values = { idle: { ...standby, row: 'Idle power', unit: 'W' } }
    for (const limit of ['', '0.4 to 0.5']) {
      const { lines } = await ask(limited(limit), values)
      expect(lines.map(({ text, state, within }) => [text, state, within])).toEqual([
        ['0.31', 'look', undefined],
        ['0.62', 'look', undefined],
      ])
      expect(lines[0]?.notes.join(' ')).toMatch(/"Limit"/iu)
    }
    const { lines } = await ask(limited('0.5'), values)
    expect(lines.map(({ within, notes }) => [within, notes])).toEqual([
      ['yes', []],
      ['no', []],
    ])
  })

  it('says that no table has the row', async () => {
    const answers = await ask(powerReport(), { peak: { ...standby, row: 'Peak power' } })
    expect(short(answers, 'state', 'text')).toEqual([['no']])
    expect(answers.lines[0]?.notes.join(' ')).toContain('Peak power')
  })
})

it('allows for binary rounding in samples and means at a limit', async () => {
  const file = npyFile(2, Float64Array.of(0.1, 0.2, 0.15000000000000002, 0.4))
  const sample = { ...npyPlane, unit: '1', max: 0.15 }
  const mean = { ...sample, region: { x: 0, y: 0, width: 2, height: 1 }, measure: 'mean' as const }
  const { lines } = await ask(file, {
    equal: mean,
    over: { ...mean, max: 0.149999999999999 },
    atLimit: { ...sample, point: { x: 0, y: 1 } },
  })
  expect(lines.map((line) => line.within)).toEqual(['yes', 'no', 'yes'])
})
