import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { textCommand } from '../src/cli/pdf.ts'
import { readText, type TextResult } from '../src/pdf-pages/node.ts'
import { sheet, sheets } from './helpers/cite.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { stackTiff } from './helpers/stack-tiff.ts'

const signal = new AbortController().signal
const reports = (n: number) =>
  sheets(Array.from({ length: n }, (_, i) => ({ words: [[`Row ${i + 1}`, 50, 50]], lines: '' })))
const collect = async (pages: AsyncIterable<TextResult>) => {
  const out: TextResult[] = []
  for await (const page of pages) out.push(page)
  return out
}
it('reads a range and a list in order, with errors between good files', async () => {
  const file = { name: 'paper.pdf', input: reports(5) }
  const out = await collect(readText([file, 'missing-file.pdf', file], { pages: '2-3,5' }))
  expect(out.map((row) => row.page)).toEqual([2, 3, 5, undefined, 2, 3, 5])
  expect(out[3]).toMatchObject({
    file: 'missing-file.pdf',
    error: expect.stringContaining('readable'),
  })
  expect(await collect(readText([file], { pages: '6' }))).toMatchObject([
    { error: expect.stringContaining('through 5') },
  ])
  expect(await collect(readText(['https://', file], { pages: '3' }))).toMatchObject([
    { error: expect.stringContaining('URL') },
    { file: 'paper.pdf', page: 3 },
  ])
  for (const pages of ['1-0', '1,1', '0', '2-9999999999', 'all,1'])
    await expect(collect(readText([file], { pages }))).rejects.toThrow(/pages/u)
  await expect(collect(readText([file], { signal: AbortSignal.abort() }))).rejects.toThrow()
})

it('writes new JSON lines and keeps one note for pages without words', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'many-'))
  const path = join(folder, 'one.pdf'),
    out = join(folder, 'all.jsonl')
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  try {
    await writeFile(
      path,
      sheets([
        { words: [], lines: '' },
        { words: [], lines: '' },
      ]),
    )
    expect(await textCommand([folder, '--output', out], signal)).toContain('2 pages')
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0]?.[0]).toContain('p. 1-2')
    const rows = (await readFile(out, 'utf8'))
      .trim()
      .split('\n')
      .map((line): unknown => JSON.parse(line))
    expect(rows).toMatchObject([
      { file: path, page: 1 },
      { file: path, page: 2 },
    ])
    await expect(textCommand([folder, '--output', out], signal)).rejects.toThrow(/exists/u)
    await expect(textCommand([folder, '--page', '1', '--pages', 'all'], signal)).rejects.toThrow(
      /--page/u,
    )
    await writeFile(path, reports(21))
    expect(await textCommand([path], signal)).toContain('p. 1\nRow 1')
    expect(write.mock.calls.at(-1)?.[0]).toContain('--pages all')
    const full = join(folder, 'full.txt')
    expect(await textCommand([path, '--pages', 'all', '--output', full], signal)).toContain(
      '21 pages',
    )
    expect(await readFile(full, 'utf8')).toContain('p. 21\nRow 21')
  } finally {
    write.mockRestore()
    await rm(folder, { recursive: true })
  }
})

it('marks hidden, covered and crossed values without changing the word tuples', async () => {
  const code =
    'BT /F 12 Tf 10 80 Td (54.1) Tj 0 -24 Td (37.2) Tj 0 -24 Td 3 Tr (23.3) Tj ET 1 w 5 84 m 44 84 l S 1 g 7 50 40 20 re f'
  const input = pageFile(code, '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>')
  const [page] = await collect(readText([{ name: 'marks.pdf', input }]))
  if (!page || 'error' in page) throw Error('No text')
  expect(page.doubts.map((d) => d.kind)).toEqual(['crossed', 'hidden', 'hidden'])
  expect(page.lines.flat().map((w) => w.length)).toEqual([5, 5, 5])
  expect(page.notes.join(' ')).toContain('37.2')
})

it('checks a stroke through a word even after a run of table rules', async () => {
  const rules = '1 w 4 32 m 80 32 l S 4 48 m 80 48 l S '
  const body = 'BT /F 12 Tf 10 80 Td (45.7) Tj ET '
  const file = (extra: string) => ({
    name: 'table.pdf',
    input: pageFile(body + rules + extra, '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>'),
  })
  const pages = await collect(readText([file(''), file('4 84 m 54 84 l S')]))
  expect(pages).toMatchObject([{ doubts: [] }, { doubts: [{ kind: 'crossed' }] }])
})

it('reads every TIFF page and names empty and uncertain answers', async () => {
  const input = stackTiff(2, 50, (_, samples) => {
    samples.fill(255)
    samples.fill(0, 510, 522)
  })
  const pages = await collect(
    readText([{ name: 'cards.tif', input }], {
      words: ({ page }) => ({
        by: 'local',
        words:
          page === 1 ? [] : [{ text: 'card', x: 8, y: 9, width: 20, height: 8, confidence: 0.2 }],
      }),
    }),
  )
  expect(pages).toMatchObject([
    { page: 1, pageCount: 2, notes: [expect.stringContaining('no words')] },
    { page: 2, readBy: 'local', doubts: [{ kind: 'unsure' }] },
  ])
})

it('keeps the numbers of a tilted scan together when it opens sideways', async () => {
  const input = stackTiff(1, 300, (_, data) => {
    for (let i = 0; i < data.length; i++) data[i] = i % 2 ? 255 : 0
  })
  const pages = await collect(
    readText([{ name: 'scan.tif', input }], {
      words: () => ({
        by: 'reader',
        words: ['C', '234', '516', '980'].map((text, i) => ({
          text,
          x: 50 + 2 * i,
          y: 20 + 65 * i,
          width: 8,
          height: 22,
        })),
      }),
    }),
  )
  const [page] = pages
  if (!page || 'error' in page) throw Error('No text')
  expect(page.lines.map((line) => line.map((w) => w[0]))).toEqual([['C', '234', '516', '980']])
  expect(page.lines[0]?.[3]?.[2]).toBeGreaterThan(200)
})

it('reads a PDF without a file extension twice', async () => {
  const one = sheet([['First', 20, 50]])
  const file = new File([Uint8Array.from(one)], 'no-ending')
  const out = await collect(readText([file, file]))
  expect(out.map((r) => 'lines' in r && r.lines[0]?.[0]?.[0])).toEqual(['First', 'First'])
})
