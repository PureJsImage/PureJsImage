import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { commandList } from '../src/cli/help.ts'
import { textCommand } from '../src/cli/pdf.ts'
import { runCommand } from '../src/command/index.ts'
import { readText as browserText, type TextInputs } from '../src/pdf-pages/index.ts'
import { readText, type TextResult } from '../src/pdf-pages/node.ts'
import { sheet, sheets } from './helpers/cite.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { scanOf } from './helpers/scan.ts'
import { stackTiff } from './helpers/stack-tiff.ts'

const signal = new AbortController().signal
const reports = (n: number) =>
  sheets(Array.from({ length: n }, (_, i) => ({ words: [[`Row ${i + 1}`, 50, 50]], lines: '' })))
const collect = async (pages: AsyncIterable<TextResult>) => {
  const out: TextResult[] = []
  for await (const page of pages) out.push(page)
  return out
}
it('accepts files and named inputs as browser TextInputs', async () => {
  const input = reports(1)
  const files: TextInputs = [
    new File([Uint8Array.from(input)], 'one.pdf'),
    { name: 'two.pdf', input },
  ]
  const pages = await collect(browserText(files))
  expect(pages.map((page) => page.file)).toEqual(['one.pdf', 'two.pdf'])
})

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
    expect(write.mock.calls[0]?.[0]).toContain(`text ${path} --pages 1-2 --words tesseract`)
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
    const first = join(folder, 'first.txt')
    expect(await textCommand([path, '--output', first], signal)).toContain('20 pages')
    expect((await readFile(first, 'utf8')).trim()).toMatch(/p\. 20\nRow 20$/u)
    expect(write.mock.calls.flat().join('')).toContain(`text ${path} --pages 21`)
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

it('reports an unreadable file as the help says', async () => {
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  try {
    expect(await textCommand(['no-file.pdf'], signal)).toBe('')
    expect(process.exitCode).toBe(2)
    expect(write.mock.calls).toEqual([['"no-file.pdf  Choose a readable file or folder."\n']])
    const line: unknown = JSON.parse(await textCommand(['no-file.pdf', '--json'], signal))
    expect(line).toMatchObject({ file: 'no-file.pdf', error: expect.any(String) })
    expect(write).toHaveBeenCalledTimes(1)
    expect(commandList().output).toContain(
      'text cannot read, it prints a sentence on stderr, or a JSON line with --json, and exits with 2',
    )
  } finally {
    process.exitCode = 0
    write.mockRestore()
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

it('names the remaining pages of one PDF and reads a whole folder', async () => {
  const input = reports(30)
  const out = await collect(readText([{ name: 'log.pdf', input }]))
  expect(out).toHaveLength(20)
  expect(out[0]).toMatchObject({ notes: [expect.stringContaining("pages: '21-30'")] })
  const folder = await mkdtemp(join(tmpdir(), 'many-'))
  const path = join(folder, 'a scan.pdf')
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  try {
    await writeFile(path, input)
    expect(await collect(readText(folder))).toHaveLength(30)
    expect(await collect(readText(path, { pages: 'all' }))).toHaveLength(30)
    await textCommand([path, '--fonts', 'none', '--output', join(folder, 'log.txt')], signal)
    expect(write.mock.calls.flat().join('')).toContain(`text '${path}' --pages 21-30 --fonts none`)
  } finally {
    write.mockRestore()
    await rm(folder, { recursive: true })
  }
})

const font = '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>'
const show = (s: string, x: number, y: number) => `BT /F 5 Tf ${x} ${y} Td (${s}) Tj ET`
async function printed(code: string) {
  const [page] = await collect(readText([{ name: 'sample.pdf', input: pageFile(code, font) }]))
  if (!page || 'error' in page) throw Error('No text')
  return page
}

it('warns about the number under the patch even when its replacement starts to the left', async () => {
  for (const x of [19, 20, 21]) {
    const page = await printed(
      `${show('22.4', 20, 70)} 1 g 17 67 22 9 re f 0 g ${show('25.8', x, 70)}`,
    )
    expect(page.doubts.map(({ line, word }) => page.lines[line]?.[word]?.[0])).toEqual(['22.4'])
  }
})

it('keeps short readings with their labels and leaves running text in columns', async () => {
  const pairs = [
    ['Air flow', '18 L'],
    ['Load', '82 W'],
    ['Total', '92 W'],
  ]
  const page = await printed(
    pairs
      .map(
        ([label, value], i) =>
          `${show(label ?? '', 5, 80 - 10 * i)} ${show(value ?? '', 60, 80 - 10 * i)}`,
      )
      .join(' '),
  )
  expect(page.lines.map((row) => row.map((w) => w[0]).join(' '))).toEqual(
    pairs.map((pair) => pair.join(' ')),
  )
  const fields = await printed(
    [80, 70, 60].map((y) => `${show('Name:', 5, y)} ${show('Item', 60, y)}`).join(' '),
  )
  expect(fields.lines).toHaveLength(3)
  const text = await printed(
    [80, 70, 60].map((y) => `${show('Here we go', 5, y)} ${show('on again', 60, y)}`).join(' '),
  )
  expect(text.lines).toHaveLength(6)
})

it('keeps the unit column and the heading together above a long label', async () => {
  const code = [
    show('Item /', 5, 90),
    show('Power', 40, 90),
    show('Mode', 5, 70),
    show('Unit', 60, 70),
    show('Read', 80, 70),
    show('No load at 2 max', 5, 50),
    show('W', 60, 50),
    show('1', 80, 50),
  ]
  const page = await printed(code.join(' '))
  expect(page.lines.map((row) => row.map((w) => w[0]).join(' '))).toEqual([
    'Item / Power',
    'Mode Unit Read',
    'No load at 2 max W 1',
  ])
})

it('summarizes marked files and uncertain words but names every empty picture', async () => {
  const picture = stackTiff(1, 50, (_, samples) => {
    samples.fill(255)
    samples.fill(0, 510, 522)
  })
  const hidden = pageFile('BT /F 10 Tf 3 Tr 10 80 Td (Old) Tj ET', font)
  const names = Array.from({ length: 14 }, (_, i) => `pic${i}.tif`)
  const paths = [...names, ...names.map((n) => `${n}.pdf`)]
  const input = (path: string) => (path.endsWith('.pdf') ? hidden : picture)
  let index = 0
  const run = (flags: string[]) =>
    runCommand(
      ['text', ...paths, ...flags],
      {
        stat: async (path) => ({ folder: false, bytes: input(path).length }),
        list: async () => [],
        write: async () => {},
        read: async (path) => input(path),
      },
      {
        words: () => ({
          by: 'local reader',
          words:
            index++ % 14 >= 10
              ? []
              : [{ text: 'card', x: 8, y: 9, width: 20, height: 8, confidence: 0.2 }],
        }),
      },
    )
  const { stdout, stderr } = await run([])
  expect(stdout).toContain('[? card]')
  expect(stderr).toContain('10 words in 10 files')
  expect(stderr).toContain('pic2.tif and 7 more')
  expect(stderr).toContain('pic9.tif.pdf and 4 more')
  for (const name of names.slice(10)) expect(stderr).toContain(`${name} p. 1`)
  const json = await run(['--json'])
  expect(String(json.stdout).match(/Uncertain reading/gu)).toHaveLength(10)
  expect(String(json.stdout).match(/Possibly hidden/gu)).toHaveLength(14)
})

it('reports a possible decimal point and an unchecked drawing without hiding the digits', async () => {
  const number = 'BT /F 10 Tf 10 56 Td 3 Tc (45) Tj ET '
  const dot = '17 56 1.5 1.5 re f '
  expect((await printed(number + dot)).doubts).toMatchObject([
    { kind: 'unsure', reason: expect.stringContaining('decimal point') },
  ])
  const dense = await printed(number + dot.repeat(512))
  expect(dense.doubts).toEqual([])
  expect(dense.notes.join()).toContain('Too many overlapping shapes')
})

it('checks table rules that reach the type with an opaque graphics state', async () => {
  const input = pageFile(
    '.4 .4 .4 rg /G gs 10 20 70 1 re f 0 g BT /F 10 Tf 10 70 Td (36.2) Tj ET .4 G 1 w 8 73 m 45 73 l S',
    `${font}/ExtGState<</G<</ca 1/BM/Normal>>>>`,
  )
  expect(await collect(readText([{ name: 'rules.pdf', input }]))).toMatchObject([
    { doubts: [{ kind: 'crossed' }] },
  ])
})

it('asks for a check of invisible scan text without saying the printed value is hidden', async () => {
  const input = await scanOf(pageFile(show('32', 10, 70), font), '/F 5 Tf 10 70 Td (32) Tj')
  const [result] = await collect(readText([{ name: 'scan.pdf', input }]))
  expect(result).toMatchObject({
    doubts: [{ kind: 'unsure', reason: expect.stringContaining('scan') }],
  })
})

it('keeps confidence with each reading when a picture has pairs of labels and values', async () => {
  const input = stackTiff(1, 200, (_, data) => {
    for (let i = 0; i < data.length; i++) data[i] = i % 2 ? 255 : 0
  })
  const [page] = await collect(
    readText([{ name: 'card.tif', input }], {
      words: () => ({
        by: 'test reader',
        words: [25, 70, 115].flatMap((y, i) => [
          { x: 10, y, width: 38, height: 12, text: 'LOAD', confidence: 1 },
          { x: 110, y, width: 22, height: 12, text: String(10 + i), confidence: 0.6 },
          { x: 138, y, width: 15, height: 12, text: 'W', confidence: 1 },
        ]),
      }),
    }),
  )
  if (!page || 'error' in page) throw Error('No words')
  expect(page.lines.map((r) => r.map((w) => w[0]).join(' '))).toEqual([
    'LOAD 10 W',
    'LOAD 11 W',
    'LOAD 12 W',
  ])
  expect(page.confidence).toEqual(Array(3).fill([1, 0.6, 1]))
})

it('keeps partially obscured digits for review when some ink remains', async () => {
  const page = await printed('BT /F 10 Tf 10 60 Td (45) Tj ET 1 g 17 59 4 6 re f')
  expect(page.doubts).toMatchObject([
    { kind: 'unsure', reason: expect.stringContaining('covered') },
  ])
  const clipped = await printed('q 15 0 50 100 re W n BT /F 10 Tf 10 60 Td (45) Tj ET Q')
  expect(clipped.doubts).toMatchObject([
    { kind: 'unsure', reason: expect.stringContaining('clip') },
  ])
})

it('keeps invisible words for review when the page paints ink in the same place', async () => {
  const page = await printed(
    `${show('Title', 10, 85)} 10 70 3 3 re f BT /F 5 Tf 3 Tr 10 70 Td (32) Tj ET`,
  )
  expect(page.doubts).toMatchObject([{ kind: 'unsure', reason: expect.stringContaining('scan') }])
})
it('tells a highlight behind a word from a line through it', async () => {
  const highlight = await printed('1 .8 .7 rg 8 69 60 3 re f 0 g BT /F 10 Tf 10 68 Td (36.2) Tj ET')
  expect(highlight.doubts).toEqual([])
  const slanted = await printed('BT /F 10 Tf 10 40 Td (48.1) Tj ET .8 0 0 RG .6 w 8 41 m 36 45 l S')
  expect(slanted.doubts.map(({ kind }) => kind)).toEqual(['crossed'])
})

it('keeps prose beside a list of counted items apart', async () => {
  const small = (s: string, x: number, y: number) => `BT /F 3 Tf ${x} ${y} Td (${s}) Tj ET`
  const prose = [
    'Read these notes',
    'about fire and dam-',
    'age, or injury can hap-',
    'pen to you and others.',
    'Then keep this book',
    'and read it again',
  ]
  const items = ['1 x Drone', '1 x Remote', '1 x Cable', '1 x Battery']
  const page = await printed(
    [
      ...prose.map((s, i) => small(s, 5, 90 - 4 * i)),
      ...items.map((s, i) => small(s, 60, 90 - 4 * i)),
    ].join(' '),
  )
  expect(page.lines.map((row) => row.map(([word]) => word).join(' '))).toEqual([...prose, ...items])
})
