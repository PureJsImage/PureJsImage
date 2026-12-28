import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { cite, findTableNames } from '../src/cite/node.ts'
import { nodeHost } from '../src/cli/node-host.ts'
import { tablesCommand } from '../src/cli/tables.ts'
import { collectCommand } from '../src/collect/command.ts'
import { collectFolder } from '../src/collect/node.ts'
import { drawn, sheets } from './helpers/cite.ts'
import { type Merged, mergedTable, powerReport } from './helpers/merged-table.ts'

const signal = new AbortController().signal
let root = ''
const at = (name: string) => join(root, name)
const page = (heading: string, unit = 'W') =>
  drawn([30, 180, 330, 490], 700, [
    ['Mode', heading, 'Limit'],
    ['Channel 1', `12.50 ${unit}`, `23 ${unit}`],
    ['Channel 2', `-1 ${unit}`, `27 ${unit}`],
  ])
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'folder-names-'))
  await mkdir(at('reports'))
  await writeFile(at('reports/a.pdf'), sheets([page('Output power'), page('Output power', 'mW')]))
  await writeFile(at('reports/b.pdf'), sheets([page('Output power')]))
  await writeFile(at('reports/c.pdf'), sheets([page('Pwr outputs')]))
  await writeFile(at('reports/d.pdf'), sheets([page('Total power supply unit')]))
  await writeFile(at('reports/text.txt'), 'other')
  await writeFile(at('broken.pdf'), 'not a pdf')
  await writeFile(at('merged.pdf'), powerReport())
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

it('counts files once, keeps units apart and matches every word in either order', async () => {
  const result = await findTableNames(at('reports'), { names: ['output power', 'channel'] })
  expect(result).toMatchObject({ files: 4, skipped: 1, missing: { count: 0 } })
  const [power, channel] = result.results
  expect(power).toMatchObject({
    files: 3,
    omitted: 0,
    groups: [
      {
        by: 'heading',
        heading: 'Output power',
        files: 2,
        why: 'same words',
        each: 'row',
        numbered: true,
        ranges: [
          { unit: 'W', min: -1, max: 12.5 },
          { unit: 'mW', min: -1, max: 12.5 },
        ],
        example: { file: 'a.pdf', page: 1, row: 'Channel 1', text: '12.50 W' },
      },
      { by: 'heading', heading: 'Pwr outputs', files: 1, why: 'outputs / output, pwr / power' },
    ],
  })
  expect(channel?.groups).toMatchObject([
    {
      by: 'row',
      numbered: true,
      files: 4,
      heading: 'Output power',
      pairFiles: 2,
      also: [
        { name: 'Pwr outputs' },
        { name: 'Total power supply unit' },
        { name: 'Limit', files: 4 },
      ],
    },
  ])
  expect(result.draft?.values['output power']?.ask).toEqual([
    { each: 'row', heading: 'Output power' },
    { each: 'row', heading: 'Pwr outputs' },
  ])
})

it('runs the draft of the command as printed and keeps merged names', async () => {
  const input = at('merged.pdf')
  const json = await tablesCommand(
    [input, '--names', 'measured', '--names', 'limit', '--json'],
    signal,
  )
  const result = await findTableNames(input, { names: ['measured', 'limit'] })
  expect(json).toEqual(JSON.stringify(result))
  expect(result.draft?.values.measured?.ask).toEqual([
    { each: 'row', heading: ['Measured (mW)', 'Unit 1'] },
  ])
  const answer = await collectCommand(
    nodeHost,
    [input, '--job', JSON.stringify(result.draft), '--output', at('job')],
    signal,
  )
  expect(answer).toMatchObject({ files: 1, found: { failed: 0, no: 0 } })
})

it('asks for every row of a column, also when two rows have one name', async () => {
  const folder = at('fans')
  await mkdir(folder)
  const fans = [30, 130, 230, 330]
  const many = drawn(fans, 700, [
    ['Fan', 'Speed', 'Air (m/s)', 'Power (W)'],
    ['A', 'Low', '1.5', '12.6'],
    ['A', 'High', '2.4', '23.4'],
    ['B', 'Low', '1.8', '14.2'],
    ['B', 'High', '2.9', '31.7'],
  ])
  // One reading above its limit has a question of its own, after the question for all rows.
  const one = drawn(fans, 700, [
    ['Test', 'Unit', 'Rated power (W)', 'Air (m/s)'],
    ['Full load', 'W', '45', '3.1'],
    ['Limit', 'W', '50', '4.0'],
  ])
  await writeFile(join(folder, 'a one.pdf'), sheets([one]))
  await writeFile(join(folder, 'many.pdf'), sheets([many]))
  const { draft, results } = await findTableNames(folder, { names: ['power'] })
  expect(draft?.values).toEqual({
    power: {
      ask: [
        { each: 'row', heading: 'Power (W)' },
        { row: 'Full load', heading: 'Rated power (W)' },
      ],
    },
  })
  expect(results[0]?.groups[0]).not.toHaveProperty('alternatives')
  const text = await tablesCommand([folder, '--names', 'power'], signal)
  expect(text).toContain('1 | each row | Power (W) | 12.6 to 31.7 W | many.pdf p. 1, A > Low: 12.6')
  if (!draft) return
  const { found } = await collectFolder(folder, at('fan-answers'), draft)
  // The second table has no lines.
  expect(found).toEqual({ yes: 1, look: 4, unclear: 0, no: 0, failed: 0 })
  const csv = await readFile(join(at('fan-answers'), 'table.csv'), 'utf8')
  expect(csv.split('\r\n').map((line) => line.split(',').slice(2, 5).join())).toEqual([
    'item,state,value',
    // "Rated power" has its own question. Its row "Limit" is no reading.
    ',yes,45',
    'A > Low,look,12.6',
    'A > High,look,23.4',
    'B > Low,look,14.2',
    'B > High,look,31.7',
    '',
  ])
})

it('finds the reading above the limit in any order of the files and tables', async () => {
  const modes = [30, 130, 250, 370]
  const tableAt = (top: number, ...rows: string[][]) =>
    drawn(modes, top, [['Mode', 'Air (m/s)', 'Output power (W)'], ...rows])
  const table = (...rows: string[][]) => tableAt(700, ...rows)
  const few = table(['Low', '2.0', '8'], ['Medium', '2.1', 'N/A'], ['High', '2.2', ''])
  const all = table(['Low', '2.0', '8'], ['Medium', '2.1', '15'], ['High', '2.2', '29'])
  const low = table(['Low', '2.0', '8'], ['Off', '0.0', ''])
  const high = tableAt(500, ['High', '2.2', '29'], ['Off', '0.0', ''])
  const folders = { few: [[few], [all]], all: [[all], [few]], pages: [[low, high]] }
  for (const [name, files] of Object.entries(folders)) {
    const folder = at(`order-${name}`)
    await mkdir(folder)
    for (const [i, pages] of files.entries())
      await writeFile(join(folder, `${i}.pdf`), sheets(pages))
    const { draft } = await findTableNames(folder, { names: ['output power'] })
    const ask = [{ each: 'row', heading: 'Output power (W)' }]
    expect(draft?.values, name).toEqual({ 'output power': { ask } })
    const job = { values: { power: { ask, unit: 'W', max: 20 } } }
    await collectFolder(folder, at(`order-${name}-out`), job)
    const csv = await readFile(join(at(`order-${name}-out`), 'table.csv'), 'utf8')
    // It is not certain that the table of the second page is a new one.
    expect(csv, name).toContain(name === 'pages' ? ',look,29,W,' : ',yes,29,W,,20,no,')
  }
})

it('says when the job cannot give all values of a file', async () => {
  const folder = at('more-values')
  await mkdir(folder)
  let count = 0
  const said = async (rows: string[][]) => {
    await writeFile(join(folder, 'a.pdf'), sheets([drawn([30, 150, 300, 450], 700, rows)]))
    const output = join(folder, `job-${++count}.json`)
    return tablesCommand([folder, '--names', 'output power', '--output', output], signal)
  }
  const more = '"output power" has more values in 1 file than the job asks for.'
  expect(
    await said([
      ['Mode', 'Output power 1 (W)', 'Output power 2 (W)'],
      ['Low', '8', '9'],
      ['High', '10', '29'],
    ]),
  ).toContain('Names with another number, such as "Output power 2 (W)", have no question.')
  expect(
    await said([
      ['Mode', 'Output power avg (W)', 'Output power peak (W)'],
      ['Low', '8', '9'],
      ['High', '10', '29'],
    ]),
  ).toContain(more)
  expect(
    await said([
      ['Item', 'Sample A', 'Sample B'],
      ['Output power (W)', '8', '29'],
      ['Weight (kg)', '2', '3'],
    ]),
  ).toContain(more)
  const whole = await said([
    ['Mode', 'Air (m/s)', 'Output power (W)'],
    ['Low', '2', '8'],
    ['High', '3', '29'],
  ])
  expect(whole).not.toMatch(/more values|another number/u)
})

it('asks for every row when most readings are texts', async () => {
  const bands = [30, 130, 330]
  await writeFile(
    at('bands.pdf'),
    sheets([
      drawn(bands, 700, [
        ['Band', 'Frequency', 'Mode'],
        ['A', '2402 to 2480 MHz', 'DTS'],
        ['B', '5150 to 5250 MHz', 'NII'],
        ['C', '13.56', 'DXX'],
      ]),
    ]),
  )
  const { draft } = await findTableNames(at('bands.pdf'), { names: ['frequency'] })
  expect(draft?.values).toEqual({ frequency: { ask: [{ each: 'row', heading: 'Frequency' }] } })
})

it('lists common names without a phrase, separates unread files and counts the missing ones', async () => {
  const common = await tablesCommand(
    [at('reports'), '--names', '--max-names', '1', '--json'],
    signal,
  )
  const report: unknown = JSON.parse(String(common))
  expect(report).toMatchObject({
    results: [{ phrase: '', files: 4, omitted: 4, groups: [{ files: 4 }] }],
  })
  const result = await findTableNames([at('reports'), at('broken.pdf')], {
    names: ['output power'],
    maxNames: 1,
  })
  expect(result).toMatchObject({
    failed: 1,
    problems: [{ file: 'broken.pdf' }],
    missing: { count: 1, files: ['reports/d.pdf'] },
    results: [{ files: 3, omitted: 1 }],
  })
  const absent = await findTableNames(at('merged.pdf'), { names: ['absent'] })
  expect(absent.draft).toBeUndefined()
})

it('counts groups left out and splits long drafts into lists the job can run', async () => {
  const input = at('many.pdf')
  const rows = Array.from({ length: 22 }, (_, i) => [`Fan ${String.fromCharCode(65 + i)}`, '12 W'])
  await writeFile(input, sheets([drawn([30, 180, 330], 700, [['Fan', 'Power'], ...rows])]))
  const text = String(await tablesCommand([input, '--names', 'fan'], signal))
  expect(Buffer.byteLength(text)).toBeLessThan(2000)
  expect(text).toContain('12 more groups')
  const all = await findTableNames(input, { names: ['fan'], maxNames: 22 })
  expect(all.results[0]?.omitted).toBe(0)
  expect(all.draft?.values.fan?.ask).toHaveLength(20)
  expect(all.draft?.values['fan part 2']?.ask).toHaveLength(2)
})

it('checks the request and honors cancellation', async () => {
  await expect(findTableNames(at('reports'), { names: [' '] })).rejects.toThrow(/phrases/u)
  await expect(findTableNames(at('reports'), { maxNames: 0 })).rejects.toThrow(/maxNames/u)
  await expect(findTableNames(at('reports'), { signal: AbortSignal.abort() })).rejects.toThrow(
    /abort/iu,
  )
  await expect(tablesCommand([root, '--all'], signal)).rejects.toThrow(/with --names/u)
  await expect(
    tablesCommand([at('merged.pdf'), '--names', 'absent', '--output', at('empty.json')], signal),
  ).rejects.toThrow(/No job/u)
  await expect(readFile(at('empty.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(tablesCommand([root, '--names', '--csv'], signal)).rejects.toThrow(/--csv/u)
  await expect(tablesCommand([root, '--max-names', '1'], signal)).rejects.toThrow(/with --names/u)
})

it('samples both ends of the folder and the page list and counts misses by phrase', async () => {
  const folder = at('spread')
  await mkdir(folder)
  const file = sheets([{ words: [['Other words', 30, 700]], lines: '' }])
  for (let i = 0; i < 30; i++)
    await writeFile(join(folder, `${String(i).padStart(2, '0')}.pdf`), file)
  const pages = Array.from({ length: 21 }, (_, i) =>
    page(i === 10 ? 'Current' : i === 20 ? 'Power' : 'Distance'),
  )
  await writeFile(join(folder, '30.pdf'), sheets(pages))
  const text = await tablesCommand([folder, '--names'], signal)
  expect(text).toContain('Sample of 30/31 PDFs, up to 20 pages')
  expect(text).toContain('30.pdf p. 21, Channel 1: 12.50 W')
  expect(text).toContain('No names in 29 files: 00.pdf, 01.pdf, 02.pdf and others.')
  expect(text).not.toContain('Current')
  expect(await tablesCommand([folder, '--names', '--all'], signal)).toContain('Current')
  // A search reads the page that the sample left out.
  const found = await tablesCommand([folder, '--names', 'power', '--names', 'current'], signal)
  expect(found).toContain('All 31 PDFs')
  expect(found).toContain('30.pdf p. 11, Channel 1: 12.50 W')
  expect(found).toContain('No match in 30 files')
})

it('counts spellings, drops row numbers and keeps the unit in each question', async () => {
  const folder = at('units')
  await mkdir(folder)
  const names = [
    'Output power (W)',
    'Output power (W)',
    'Output power [dBm]',
    'Output Power',
    'Output power (peak)',
  ]
  for (const [i, name] of names.entries()) {
    const data =
      i < 2
        ? drawn([30, 90, 260, 390], 700, [
            ['No', 'Test', 'Actual'],
            [String(7 + i * 2), name, '123'],
            ['11', 'Current', '456'],
          ])
        : drawn([30, 260, 390], 700, [
            ['Test', 'Actual'],
            [name, '123'],
            ['Current', '456'],
          ])
    await writeFile(join(folder, `${i}.pdf`), sheets([data]))
  }
  const result = await findTableNames(folder, { names: ['output power'] })
  expect(result.results[0]?.groups).toMatchObject([
    {
      files: 4,
      row: 'Output power (W)',
      spellings: [
        { name: names[0], files: 2 },
        { name: names[2], files: 1 },
        { name: names[3], files: 1 },
      ],
    },
    { files: 1, row: names[4] },
  ])
  const asks = result.draft?.values['output power']?.ask
  expect(asks?.map((a) => a.row)).toEqual([names[0], ...names.slice(2)])
  for (const i of [0, 1]) {
    const answer = await cite(join(folder, `${i}.pdf`), asks?.[0])
    expect(answer.found).toBe('yes')
    expect(answer.citations[0]?.regions[0]?.text).toBe('123')
  }
  const common = await findTableNames(folder)
  for (const group of common.results[0]?.groups ?? [])
    expect(String(group[group.by])).toMatch(/\p{L}/u)
  const text = await tablesCommand([folder, '--names', 'output power'], signal)
  expect(text).toContain('Output power (W) in 2')
})

it('writes a job for four laboratories that reads the measurements beside the limits', async () => {
  const folder = at('labs')
  await mkdir(folder)
  const labs = [
    drawn([30, 190, 300, 410, 520], 700, [
      ['Test', 'Unit', 'Measured', 'Limit'],
      ['Output power', 'W', '100', '999'],
      ['Input current', 'A', '200', '999'],
      ['Supply voltage', 'V', '300', '999'],
    ]),
    drawn([30, 190, 320, 460], 700, [
      ['Quantity', 'Reading', 'Limit'],
      ['Pwr output', '101 W', '999'],
      ['Current input', '201 A', '999'],
      ['Voltage supply', '301 V', '999'],
    ]),
    drawn([30, 80, 240, 370, 500], 700, [
      ['No', 'Test', 'Actual', 'Limit'],
      ['3', 'Output Power (W)', '102', '999'],
      ['4', 'Input Current (A)', '202', '999'],
      ['5', 'Supply Voltage (V)', '302', '999'],
    ]),
    mergedTable([30, 140, 290, 425, 565], 700, [
      ['Mode', 0, 0, 2],
      ['Results', 0, 1, 1, 3],
      ...['Max output power (W)', 'Max input current (A)', 'Max supply voltage (V)'].map(
        (name, j): Merged => [name, 1, j + 1],
      ),
      ['Full load', 2, 0],
      ['103', 2, 1],
      ['203', 2, 2],
      ['303', 2, 3],
      ['Limit', 3, 0],
      ['999', 3, 1],
      ['999', 3, 2],
      ['999', 3, 3],
    ]),
  ]
  for (const [i, lab] of labs.entries()) await writeFile(join(folder, `${i}.pdf`), sheets([lab]))
  const job = at('my job.json')
  const quantities = ['output power', 'input current', 'supply voltage']
  const args = [folder, ...quantities.flatMap((q) => ['--names', q]), '--output', job]
  const text = await tablesCommand(args, signal)
  expect(text).toContain(`purejsimage evidence ${folder} --job '${job}' --output RESULT`)
  expect(text).toContain('Full load | Results > Max output power (W)')
  await expect(tablesCommand(args, signal)).rejects.toThrow(/exists/u)
  await expect(tablesCommand([...args, '--overwrite'], signal)).rejects.toThrow(/--overwrite/u)
  const output = at('answers')
  const answer = await collectCommand(nodeHost, [folder, '--job', job, '--output', output], signal)
  expect(answer).toMatchObject({ found: { yes: 9, look: 3 } })
  const csv = await readFile(join(output, 'table.csv'), 'utf8')
  for (const [i] of labs.entries())
    for (const [j, q] of quantities.entries())
      expect(csv).toContain(`${i}.pdf,${q},,${i === 2 ? 'look' : 'yes'},${100 * (j + 1) + i},`)
})

it('shows five groups per phrase and keeps distinct job names after punctuation is removed', async () => {
  const file = at('ten.pdf')
  const rows = ['Output power', 'Gain'].flatMap((name) =>
    ['A', 'B', 'C', 'D', 'E'].map((letter) => [`${name} ${letter}`, '12 W']),
  )
  await writeFile(file, sheets([drawn([30, 180, 330], 700, [['Test', 'Reading'], ...rows])]))
  const text = String(
    await tablesCommand([file, '--names', 'output power', '--names', 'gain'], signal),
  )
  expect(text.match(/^1 \| /gmu)).toHaveLength(10)
  expect(Buffer.byteLength(text)).toBeLessThan(1000)
  const result = await findTableNames(file, { names: ['gain!', 'GAIN?'] })
  expect(Object.keys(result.draft?.values ?? {})).toEqual(['gain', 'GAIN 2'])
})

it('finds raised and lowered parts of a heading and keeps separate words apart', async () => {
  const file = at('scripts.pdf')
  const table = drawn([30, 115, 200, 285, 370, 455], 700, [
    ['Test', 'Gas', 'V', 'NO', 'Out put'],
    ['Low', '12', '13', '14', '15'],
    ['High', '22', '23', '24', '25'],
  ])
  table.words.push(['out', 212.7, 685, 9], ['x', 306, 689, 9])
  await writeFile(file, sheets([table]))
  for (const name of ['Vout', 'NOx']) {
    const { results, draft } = await findTableNames(file, { names: [name] })
    expect(results[0]?.files).toBe(1)
    expect(draft).toBeDefined()
    if (!draft) continue
    const { found } = await collectFolder(file, at(`scripts-${name}`), draft)
    expect(found).toEqual({ yes: 2, look: 0, unclear: 0, no: 0, failed: 0 })
  }
  const other = await findTableNames(file, { names: ['output', 'NOₓ'] })
  expect(other.results.map(({ files }) => files)).toEqual([0, 1])
})

it('finds words split at the end of a line', async () => {
  const file = at('broken-heading.pdf')
  const table = drawn([30, 150, 290, 450], 700, [
    ['Test', '', ''],
    ['Low', '12', '13'],
    ['High', '22', '23'],
  ])
  table.words.push(
    ['Tempera-', 156, 692, 8],
    ['ture', 156, 683, 8],
    ['Out-', 296, 692, 8],
    ['put current', 296, 683, 8],
  )
  await writeFile(file, sheets([table]))
  for (const name of ['temperature', 'output current']) {
    const answer = await findTableNames(file, { names: [name] })
    expect(answer.results[0]?.files).toBe(1)
  }
})

it('includes all readings when the second column distinguishes rows', async () => {
  const file = at('repeated.pdf')
  const table = drawn([30, 150, 290, 450], 700, [
    ['Fan', 'Power (W)', 'Limit (W)'],
    ['Alpha', '42', '60'],
    ['Alpha', '17', '60'],
    ['Alpha', '33', '60'],
    ['Beta', '51', '60'],
  ])
  table.words.push(['Table 1. Power', 36, 708])
  await writeFile(file, sheets([table]))
  const answer = await findTableNames(file, { names: ['power'] })
  expect(answer.results[0]?.groups).toMatchObject([
    { by: 'heading', ranges: [{ unit: 'W', min: 17, max: 51 }] },
  ])
})

it('keeps columns with distinct units apart and finds both PM headings', async () => {
  const file = at('units.pdf')
  const table = drawn([30, 125, 220, 315, 410, 505], 700, [
    ['Test', 'Output (V)', 'Output (A)', 'PM2.5', 'PM10'],
    ['Low', '12', '13', '14', '15'],
    ['High', '22', '23', '24', '25'],
  ])
  await writeFile(file, sheets([table]))
  const answer = await findTableNames(file, { names: ['output', 'PM'] })
  expect(answer.results.map((r) => r.groups.map((g) => g.heading))).toEqual([
    ['Output (V)', 'Output (A)'],
    ['PM10', 'PM2.5'],
  ])
})

it('shows the columns of a matching title without guessing between identical tables', async () => {
  const file = at('titles.pdf')
  const table = drawn([30, 150, 290, 450], 700, [
    ['Test', 'Measured', 'Limit'],
    ['Low', '12', '13'],
    ['High', '22', '23'],
  ])
  const title = 'Table 1. Output power'
  table.words.push([title, 36, 708])
  const other = drawn([30, 150, 290, 450], 550, [
    ['Test', 'Measured', 'Limit'],
    ['Low', '120', '130'],
    ['High', '220', '230'],
  ])
  other.words.push(['Table 2. Voltage', 36, 558])
  await writeFile(
    file,
    sheets([
      { words: [...table.words, ...other.words], lines: [table.lines, other.lines].join(' ') },
    ]),
  )
  const result = await findTableNames(file, { names: ['output power'] })
  expect(result.results[0]).toMatchObject({
    files: 1,
    missing: { count: 0 },
    groups: [{ by: 'title', title, columns: [['Measured'], ['Limit']] }],
  })
  expect(result.draft).toBeUndefined()
  const text = await tablesCommand([file, '--names', 'output power'], signal)
  expect(text).toContain('title')
  expect(text).toContain('Measured')
  expect(text).toContain('Limit')
  await expect(
    tablesCommand([file, '--names', 'output power', '--output', at('titles.json')], signal),
  ).rejects.toThrow(/title/u)
})

it('explains how to ask for names below the first heading', async () => {
  const file = at('first.pdf')
  const table = drawn([30, 150, 290, 450], 700, [
    ['Time (min)', 'Current (A)', 'Power (W)'],
    ['0', '12', '13'],
    ['10', '22', '23'],
  ])
  // A page with the phrase but no table must not supply the heading of the next page.
  await writeFile(file, sheets([{ words: [['Time (s)', 36, 686]], lines: '' }, table]))
  const result = await findTableNames(file, { names: ['time'] })
  expect(result.results[0]?.groups).toMatchObject([
    { by: 'each', each: 'Time (min)', example: { page: 2 } },
  ])
  expect(result.missing.count).toBe(0)
  expect(result.draft).toBeUndefined()
  const text = await tablesCommand([file, '--names', 'time'], signal)
  expect(text).toContain('row names')
  expect(text).toContain('below "Time (min)". Use "each":"row"')
  expect(text).toContain('Current (A)')
})

it('finds the first heading beside a heading printed on two lines', async () => {
  const file = at('wrapped.pdf')
  const table = drawn(
    [30, 190, 330, 470],
    700,
    [
      ['Frequency', 'Output', 'Input'],
      ['', 'power', 'power'],
      ['100', '42', '51'],
      ['200', '17', '31'],
    ],
    [
      [0, 0],
      [0, 1],
      [0, 2],
    ],
  )
  await writeFile(file, sheets([table]))
  const answer = await findTableNames(file, { names: ['frequency'] })
  expect(answer.results[0]?.groups).toMatchObject([
    { by: 'each', each: 'Frequency', columns: [['Output power'], ['Input power']] },
  ])
})

it('finds a heading when the second column adds words to repeated row names', async () => {
  const file = at('text-label.pdf')
  const table = drawn([30, 160, 315, 480], 700, [
    ['Fan', 'Fan mode', 'Fan power (W)'],
    ['Alpha', 'Low', '42'],
    ['Alpha', 'High', '51'],
    ['Beta', 'Low', '17'],
    ['Beta', 'High', '30'],
  ])
  await writeFile(file, sheets([table]))
  const answer = await findTableNames(file, { names: ['mode', 'fan'] })
  expect(answer.results[0]?.groups).toMatchObject([{ by: 'heading', heading: 'Fan mode' }])
  expect(answer.results[1]?.groups).toMatchObject([{ by: 'heading', heading: 'Fan power (W)' }])
})
