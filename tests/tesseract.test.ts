import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cite } from '../src/cite/node.ts'
import { nodeHost } from '../src/cli/node-host.ts'
import { pageText } from '../src/cli/page.ts'
import { wordsOfTable } from '../src/cli/tesseract.ts'
import { sheet } from './helpers/cite.ts'
import { scanOf } from './helpers/scan.ts'
import { stackTiff } from './helpers/stack-tiff.ts'

const { signal } = new AbortController()
let folder = ''
const at = (name: string) => join(folder, name)
const row = (...cells: (string | number)[]) => cells.join('\t')
const table = [
  row(...'level page block par line word left top width height conf text'.split(' ')),
  row(1, 1, 0, 0, 0, 0, 0, 0, 833, 542, -1, ''),
  row(5, 1, 1, 1, 1, 1, 83, 100, 60, 34, 96.4, 'Fan'),
  row(5, 1, 1, 1, 1, 2, 500, 100, 90, 34, 41.5, '23.4'),
].join('\n')

const word = (text: string, x: number, y: number, width: number, height: number) =>
  row(5, 1, 1, 1, 1, 1, x, y, width, height, 98, text)

// The first pass misses the strip. The last pass splits a label and reverses the word order.
const readings = {
  200: [word('16', 10, 80, 12, 10)],
  400: [
    word('16', 20, 28, 24, 20),
    word('WD86mm', 90, 28, 84, 20),
    word('16', 200, 28, 24, 20),
    word('52', 280, 28, 24, 20),
  ],
  210: [word('WD86mm', 45, 174, 42, 10)],
  420: [word('WD8.6mm', 90, 28, 84, 20)],
  300: [
    word('-52', 210, 60, 18, 15),
    word('16um', 150, 60, 25, 15),
    word('WD', 68, 60, 20, 15),
    word('8.6', 89, 60, 22, 15),
    word('mm', 112, 60, 18, 15),
    word('10', 15, 60, 18, 15),
    word('16', 15, 15, 18, 15),
  ],
  833: [word('23.4', 500, 95, 80, 30)],
  1250: [word('28.4', 750, 45, 120, 45)],
}
const dense = Array.from(
  { length: 40 },
  (_, i) => [String(i + 10), 10 + 24 * (i % 8), 110 - 20 * Math.floor(i / 8)] as const,
)
const many = dense.map(([text, x, y]) =>
  word(text, Math.round((x * 300) / 72), Math.round(((130 - y) * 300) / 72) - 30, 46, 30),
)

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'purejsimage-words-'))
  const page = sheet(
    [
      ['Fan', 20, 100],
      ['23.4', 120, 100],
    ],
    '',
    '',
    '200 130',
  )
  await writeFile(at('scan.pdf'), await scanOf(page))
  // It answers as Tesseract does, and says what it was started with.
  const program = `#!${process.execPath}
const [first, ...rest] = process.argv.slice(2)
if (first === '--version') console.log('tesseract 9.8.7\\n leptonica')
else if (rest.includes('numbers') || rest.includes('many')) {
  const chunks = []
  process.stdin.on('data', part => chunks.push(part))
  process.stdin.on('end', () => {
    const width = Buffer.concat(chunks).readUInt32BE(16)
    const rows = rest.includes('many')
      ? (width === 833 && ${JSON.stringify(many)})
      : ${JSON.stringify(readings)}[width]
    if (!rows) process.exit(1)
    console.log(rows.join('\\n'))
  })
}
else if (rest.includes('caption')) {
  process.stdin.resume()
  process.stdin.on('end', () => {
    if(rest.includes('6')) console.log(${JSON.stringify([row(5, 1, 1, 1, 1, 1, 24, 28, 60, 20, 97, 'Test'), row(5, 1, 1, 1, 1, 2, 110, 28, 60, 20, 98, 'label')].join('\n'))})
  })
}
else if (rest.includes('bad')) { console.error('Failed loading\\nlanguage'); process.exit(1) }
else if (rest.includes('slow')) setInterval(() => {}, 1000)
else { let size = 0; process.stdin.on('data', (part) => { size += part.length })
  process.stdin.on('end', () => console.log(${JSON.stringify(table)} + '\\n5\\t1\\t1\\t1\\t2\\t1\\t83\\t104\\t60\\t30\\t99\\t' + [first, ...rest, size > 100].join('_'))) }
`
  await writeFile(at('tesseract'), program)
  await chmod(at('tesseract'), 0o755)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await rm(folder, { recursive: true, force: true })
})

const text = (...flags: string[]) => pageText(nodeHost, [at('scan.pdf'), ...flags], signal)

it('takes the words from the table of Tesseract', () => {
  expect(wordsOfTable(`${table}\n`)).toEqual([
    { text: 'Fan', x: 83, y: 100, width: 60, height: 34, confidence: expect.closeTo(0.964) },
    { text: '23.4', x: 500, y: 100, width: 90, height: 34, confidence: expect.closeTo(0.415) },
  ])
})

describe.skipIf(process.platform === 'win32')('--words tesseract', () => {
  it('starts the program in a folder of PATH and gives it the picture', async () => {
    vi.stubEnv('PATH', `.::${folder}`)
    const answer: unknown = JSON.parse((await text('--words', 'tesseract', '--json')).text)
    expect(answer).toMatchObject({ readBy: 'tesseract 9.8.7' })
    const all = JSON.stringify(answer)
    expect(all).toContain('stdin_stdout_-l_eng_--dpi_300_--psm_1_tsv_true')
    expect(all).toContain('0.415')
    expect((await text('--words', 'tesseract:deu+eng')).text).toContain('-l_deu+eng_')
  })

  it('says what to do when the program is missing, fails or takes another language', async () => {
    vi.stubEnv('PATH', `.:${at('nothing')}`)
    await expect(text('--words', 'tesseract')).rejects.toThrow('it is not installed here')
    vi.stubEnv('PATH', folder)
    await expect(text('--words', 'tesseract:bad')).rejects.toMatchObject({
      code: 'WORDS_FAILED',
      message: 'The program tesseract stopped with an error. Failed loading language',
    })
    for (const wrong of ['other', 'tesseract:', 'tesseract:-x', 'tesseract:../a', 'tesseract eng'])
      await expect(text('--words', wrong)).rejects.toThrow('Use --words tesseract')
    await expect(text('--hidden-words', 'replace')).rejects.toThrow('together with --words')
  })

  it('reads a missed caption at twice its size and puts its words back on the picture', async () => {
    vi.stubEnv('PATH', folder)
    const bytes = stackTiff(1, 200, (_, data) => {
      data.fill(255, 160 * 200)
      for (let y = 175; y < 185; y++) for (let x = 12; x < 86; x += 3) data[y * 200 + x] = 0
    })
    const path = at('caption.tif')
    await writeFile(path, bytes)
    const result = await pageText(
      nodeHost,
      [path, '--words', 'tesseract:caption', '--json'],
      signal,
    )
    const answer: unknown = JSON.parse(result.text)
    expect(answer).toMatchObject({
      lines: [
        [
          ['Test', expect.any(Number), 173, expect.any(Number), expect.any(Number)],
          expect.any(Array),
        ],
      ],
    })
  })

  it('marks only the numbers that differ at the same place and keeps the first reading', async () => {
    vi.stubEnv('PATH', folder)
    const path = at('numbers.tif')
    await writeFile(
      path,
      stackTiff(1, 200, (_, data) => {
        data.fill(255, 160 * 200)
        for (let y = 80; y < 90; y++) for (let x = 10; x < 22; x += 3) data[y * 200 + x] = 255
        for (let y = 174; y < 184; y++)
          for (const [start, end] of [
            [10, 22],
            [45, 87],
            [100, 112],
            [140, 152],
          ] as const)
            for (let x = start; x < end; x += 3) data[y * 200 + x] = 0
      }),
    )
    const result = await pageText(nodeHost, [path, '--words', 'tesseract:numbers'], signal)
    expect(result.text).toContain('16\n[? 16] [? WD86mm] 16 [? 52]')
  })

  it('checks a lost point with a doubled caption that scored too low to keep', async () => {
    vi.stubEnv('PATH', folder)
    const path = at('distance.tif')
    await writeFile(
      path,
      stackTiff(1, 210, (_, data) => {
        data.fill(255, 160 * 210)
        for (let y = 174; y < 184; y++) for (let x = 45; x < 87; x += 3) data[y * 210 + x] = 0
      }),
    )
    const result = await pageText(nodeHost, [path, '--words', 'tesseract:numbers'], signal)
    expect(result.text).toContain('[? WD86mm]')
  })

  it('shows both readings in the doubt and in a citation of a scan', async () => {
    vi.stubEnv('PATH', folder)
    const result = await text('--words', 'tesseract:numbers', '--json')
    const reason = 'The reader gave "23.4". A second look at another size reads "28.4".'
    const answer: unknown = JSON.parse(result.text)
    expect(answer).toMatchObject({ doubts: [{ kind: 'unsure', reason }] })
    const found = await cite(at('scan.pdf'), {
      find: '23.4',
      ...(await nodeHost.words('tesseract:numbers', undefined)),
    })
    expect(found.found).toBe('unclear')
    expect(found.reason).toContain(reason)
  })

  it('does not ask again on a scan with many numbers', async () => {
    vi.stubEnv('PATH', folder)
    const path = at('many.pdf')
    await writeFile(path, await scanOf(sheet(dense, '', '', '200 130')))
    const result = await pageText(nodeHost, [path, '--words', 'tesseract:many'], signal)
    expect(result.text).toContain('10')
  })

  it('stops the program when the command is cancelled', async () => {
    vi.stubEnv('PATH', folder)
    const stop = new AbortController()
    const { words } = await nodeHost.words('tesseract:slow')
    const page = { bytes: new Uint8Array(9), width: 9, height: 9, page: 1, dpi: 300 }
    const answer = words?.({ ...page, signal: stop.signal })
    setTimeout(() => stop.abort(new Error('enough')), 50)
    await expect(answer).rejects.toThrow()
  })
})
