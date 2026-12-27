import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { findTableNames } from '../src/cite/node.ts'
import { nodeHost } from '../src/cli/node-host.ts'
import { tablesCommand } from '../src/cli/tables.ts'
import { collectCommand } from '../src/collect/command.ts'
import { drawn, sheets } from './helpers/cite.ts'
import { powerReport } from './helpers/merged-table.ts'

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
        row: 'Channel 1',
        numbered: true,
        ranges: [
          { unit: 'W', min: -1, max: 12.5 },
          { unit: 'mW', min: -1, max: 12.5 },
        ],
        example: { file: 'a.pdf', page: 1, text: '12.50 W' },
      },
      { by: 'heading', heading: 'Pwr outputs', files: 1, why: 'outputs / output, pwr / power' },
    ],
  })
  expect(channel?.groups).toMatchObject([
    {
      by: 'row',
      numbered: true,
      files: 4,
      heading: 'Limit',
      pairFiles: 4,
      also: [
        { name: 'Output power', files: 2 },
        { name: 'Pwr outputs' },
        { name: 'Total power supply unit' },
      ],
    },
  ])
  expect(result.draft?.values.q1?.ask).toEqual([
    { row: 'Channel 1', heading: 'Output power' },
    { row: 'Channel 1', heading: 'Pwr outputs' },
  ])
})

it('runs the draft of the command as printed and keeps merged names', async () => {
  const input = at('merged.pdf')
  const json = await tablesCommand([input, '--names', 'measured', '--names', 'limit'], signal)
  const result = await findTableNames(input, { names: ['measured', 'limit'] })
  expect(json).toEqual(JSON.stringify(result))
  expect(result.draft?.values.q1?.ask).toEqual([
    { row: ['Standby power', 'No load'], heading: ['Measured (mW)', 'Unit 1'] },
  ])
  const answer = await collectCommand(
    nodeHost,
    [input, '--job', JSON.stringify(result.draft), '--output', at('job')],
    signal,
  )
  expect(answer).toMatchObject({ files: 1, found: { failed: 0, no: 0 } })
})

it('lists common names without a phrase, separates unread files and counts the missing ones', async () => {
  const common = await tablesCommand([at('reports'), '--names', '--max-names', '1'], signal)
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
  const json = String(await tablesCommand([input, '--names', 'fan'], signal))
  expect(Buffer.byteLength(json)).toBeLessThan(2000)
  expect(json).toMatch(/"groups":\[\{.*\}\],"omitted":[1-9]/u)
  const all = await findTableNames(input, { names: ['fan'], maxNames: 22 })
  expect(all.results[0]?.omitted).toBe(0)
  expect(all.draft?.values.q1?.ask).toHaveLength(20)
  expect(all.draft?.values['q1 part 2']?.ask).toHaveLength(2)
})

it('checks the request and honors cancellation', async () => {
  await expect(findTableNames(at('reports'), { names: [' '] })).rejects.toThrow(/phrases/u)
  await expect(findTableNames(at('reports'), { maxNames: 0 })).rejects.toThrow(/maxNames/u)
  await expect(findTableNames(at('reports'), { signal: AbortSignal.abort() })).rejects.toThrow(
    /abort/iu,
  )
  await expect(tablesCommand([root, '--names', '--csv'], signal)).rejects.toThrow(/--csv/u)
  await expect(tablesCommand([root, '--max-names', '1'], signal)).rejects.toThrow(/with --names/u)
})
