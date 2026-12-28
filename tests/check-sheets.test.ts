import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { CheckPlaces } from '../src/cite/check-places.ts'
import { checkSheets, readTables } from '../src/cite/node.ts'
import { nodeHost } from '../src/cli/node-host.ts'
import { tablesCommand } from '../src/cli/tables.ts'
import { textCommand } from '../src/cli/text-command.ts'
import { collectCommand } from '../src/collect/command.ts'
import { collectFolder } from '../src/collect/folder.ts'
import { checkedJob } from '../src/collect/job.ts'
import { readText, type TextPage } from '../src/pdf-pages/node.ts'
import { drawn, line, sheet, sheets } from './helpers/cite.ts'
import { pageFile } from './helpers/pdf-page.ts'

const table = drawn([42, 180, 280, 380], 700, [
  ['Test', 'Power', 'Limit'],
  ['Idle', '3.20', '4.00'],
  ['High', '5.25', '6.00'],
])
const strike = ' 185 669 m 208 669 l S'
const report = sheet(table.words, table.lines + strike)
const signal = new AbortController().signal
let folder = ''
const path = (name: string) => join(folder, name)
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'sheets-'))
  await writeFile(path('one report.pdf'), report)
})
afterAll(() => rm(folder, { recursive: true, force: true }))

it('shows a crossed table value upright from the table or the text', async () => {
  const angle = 90
  const file = sheet(table.words, table.lines + strike, `/Rotate ${angle}`)
  const name = `${'表'.repeat(80)}-end.pdf`
  for (const result of [await readTables(file), readText([{ name, input: file }])]) {
    const { sheets, shown, omitted } = await checkSheets(file, result, { name })
    expect([shown, omitted]).toEqual([1, 0])
    const { data, info } = await sharp(sheets[0]).raw().toBuffer({ resolveWithObject: true })
    expect(info.width).toBeGreaterThan(info.height)
    const frame: number[] = []
    for (let i = 0; i < data.length; i += 3)
      if (data[i] === 226 && data[i + 1] === 73 && data[i + 2] === 20)
        frame.push((i / 3) % info.width)
    expect(Math.max(...frame) - Math.min(...frame)).toBeGreaterThan(40)
  }
})

it('opens only marked sources by name and leaves table layout doubts to the page', async () => {
  const plain = sheet(table.words)
  const files = [
    { name: 'one.pdf', input: report },
    { name: 'two.pdf', input: plain },
    { name: 'three.pdf', input: report },
  ]
  const open = vi.fn((_name: string) => report)
  expect(await checkSheets(open, readText(files))).toMatchObject({ shown: 2, omitted: 0 })
  expect(open.mock.calls.flat()).toEqual(['one.pdf', 'three.pdf'])
  const answer = await readTables(plain)
  expect(answer.tables.length).toBeGreaterThan(0)
  expect(await checkSheets(plain, answer)).toMatchObject({ shown: 0, omitted: 0, sheets: [] })
})

it('groups marks, counts places, and keeps a late number before uncertain words', async () => {
  const input = sheet([
    ['Top', 50, 750],
    ['10', 50, 60],
    ['11', 100, 60],
  ])
  const base = { file: 'test.pdf', page: 1, pageCount: 1, width: 612, height: 792, notes: [] }
  const page: TextPage = {
    ...base,
    lines: Array.from({ length: 161 }, (_, i) => [['word', 50, 10 + 4 * i, 8, 4]]),
    doubts: Array.from({ length: 161 }, (_, line) => ({
      line,
      word: 0,
      kind: 'unsure',
      reason: 'Check',
    })),
  }
  page.lines.push([
    ['10', 50, 723, 12, 10],
    ['11', 100, 723, 12, 10],
  ])
  const result = await checkSheets(input, {
    ...page,
    doubts: [
      ...page.doubts,
      ...[0, 1].map((word) => ({ line: 161, word, kind: 'unsure' as const, reason: 'Check' })),
    ],
  })
  expect(result.sheets).toHaveLength(8)
  expect(result).toMatchObject({ shown: 161, omitted: 2 })
  for (const png of result.sheets) {
    const { width, height } = await sharp(png).metadata()
    expect(Math.max(width, height)).toBeLessThanOrEqual(1568)
    expect(width * height).toBeLessThanOrEqual(1200000)
  }
})

it('keeps the text, suggests a runnable command and writes only new sheets', async () => {
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  try {
    const file = path('one report.pdf')
    const output = path('first.png')
    const text = await textCommand([file, '--page', '1', '--fonts', 'none'], signal)
    expect(write.mock.calls.flat().join('')).toContain(
      `text '${file}' --page 1 --fonts none --check check.png`,
    )
    expect(text).toContain('~~3.20~~')
    expect(
      await textCommand([file, '--page', '1', '--fonts', 'none', '--check', output], signal),
    ).toEqual(text)
    expect(write.mock.calls.flat().join('')).toContain(`1 place in ${output}`)
    await expect(textCommand([file, '--fonts', 'none', '--check', output], signal)).rejects.toThrow(
      /exists/u,
    )
    await expect(textCommand([file, '--check', 'wrong.jpg'], signal)).rejects.toThrow(/png/u)
    await writeFile(path('clean.pdf'), sheet([['OK', 50, 600]]))
    await textCommand([path('clean.pdf'), '--check', path('none.png')], signal)
    expect(write.mock.calls.flat().join('')).toContain('Nothing to check')
    expect(await readdir(folder)).not.toContain('none.png')
  } finally {
    write.mockRestore()
  }
})

it('checks later names before writing any sheet', async () => {
  const many = sheets(
    Array.from({ length: 21 }, () => ({ words: [['Old', 40, 700]], lines: '3 Tr' })),
  )
  await writeFile(path('many.pdf'), many)
  await writeFile(path('all-2.png'), 'mine')
  await expect(
    textCommand(
      [
        path('many.pdf'),
        '--output',
        path('reports.txt'),
        '--pages',
        'all',
        '--check',
        path('all.png'),
      ],
      signal,
    ),
  ).rejects.toThrow(/exists/u)
  expect(await readFile(path('all-2.png'), 'utf8')).toBe('mine')
  expect(await readdir(folder)).not.toContain('all.png')
})

it('draws only the region of a wide page and reports an unreadable region', async () => {
  const bytes = pageFile(
    'BT /F 12 Tf 4700 300 Td 3 Tr (Old) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
    [],
    '',
    '',
    '5000 680',
  )
  const read = () => readText([{ name: 'wide.pdf', input: bytes }])
  expect(await checkSheets(bytes, read(), { limits: { maxPixels: 50000 } })).toMatchObject({
    shown: 1,
  })
  expect(await checkSheets(bytes, read(), { limits: { maxPixels: 1 } })).toMatchObject({
    shown: 0,
    omitted: 1,
    notes: [expect.stringContaining('wide.pdf')],
  })
})

it('shows the crossed out limit and not the good reading beside it', async () => {
  const { words, lines } = drawn([72, 172, 272, 372], 700, [
    ['Fan', 'Power (W)', 'Limit (W)'],
    ['A', '32.8', '30'],
    ['B', '26.1', '30'],
  ])
  const file = path('limit.pdf')
  await writeFile(file, sheet(words, `${lines} ${line(276, 669, 292, 669)}`))
  const power = { each: 'Fan', heading: 'Power (W)', unit: 'W', max: { heading: 'Limit (W)' } }
  const job = await checkedJob({ values: { power } })
  // The second run takes the saved citations.
  for (const kept of [0, 1]) {
    const plan = new CheckPlaces()
    const result = await collectFolder(file, path('limits'), job, {}, plan)
    expect(result).toMatchObject({ kept, found: { yes: 1, look: 1 } })
    const marks = plan.strips.flatMap((strip) => strip.marks)
    expect(marks.map(({ text, kind }) => [text, kind])).toEqual([['30', 'crossed']])
  }
})

it('keeps tables and saved evidence, including a resumed job and bare --check', async () => {
  const file = path('one report.pdf')
  const png = path('table.png')
  expect(
    await tablesCommand(
      [file, '--fonts', 'none', '--check', png, '--output', path('table.csv')],
      signal,
    ),
  ).toMatchObject({ notes: [expect.stringContaining('1 place')] })
  await expect(
    tablesCommand([file, '--fonts', 'none', '--check', png, '--overwrite'], signal),
  ).rejects.toThrow(/exists/u)
  await expect(
    tablesCommand([file, '--check', png, '--output', png, '--csv', '--overwrite'], signal),
  ).rejects.toThrow(/different names/u)
  const out = path('result')
  const job = [
    file,
    '--fonts',
    'none',
    '--job',
    JSON.stringify({ values: { power: { find: '3.20' } } }),
    '--output',
    out,
  ]
  await expect(collectCommand(nodeHost, [...job, '--check', 'bad.jpg'], signal)).rejects.toThrow(
    /png/u,
  )
  for (const [i, args] of [job, job, [out, folder]].entries()) {
    const answer = await collectCommand(nodeHost, [...args, '--check', path(`job${i}.png`)], signal)
    expect(answer).toMatchObject({ pictures: expect.stringContaining('1 place') })
  }
  expect(await collectCommand(nodeHost, [out, folder, '--check'], signal)).toHaveProperty('same')
  await writeFile(file, sheet(table.words))
  expect(
    await collectCommand(nodeHost, [out, folder, '--check', path('changed.png')], signal),
  ).toMatchObject({ pictures: expect.stringContaining('1 place not shown') })
  expect(await readdir(folder)).not.toContain('changed.png')
})

it('marks digits beside a separate minus on a text check sheet', async () => {
  for (const drawn of [true, false]) {
    const input = sheet(
      [
        ['Alpha', 32, 60, 14],
        [drawn ? '' : '-', 159, 60, 14],
        ['23.41', 172, 60, 14],
      ],
      drawn ? '1.2 w 165 64 m 171 64 l S' : '',
      '',
      '240 100',
    )
    const name = 'signed.pdf'
    const files = [{ name, input }]
    for await (const page of readText(files)) {
      if (!('lines' in page)) throw new Error('Missing page')
      const [doubt] = page.doubts
      expect(doubt?.reason).toContain('sign')
      expect(doubt && page.lines[doubt.line]?.[doubt.word]?.[0]).toBe('23.41')
    }
    expect((await checkSheets(input, readText(files), { name })).shown).toBe(1)
  }
})
