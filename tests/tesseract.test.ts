import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { nodeHost } from '../src/cli/node-host.ts'
import { pageText } from '../src/cli/page.ts'
import { wordsOfTable } from '../src/cli/tesseract.ts'
import { sheet } from './helpers/cite.ts'
import { scanOf } from './helpers/scan.ts'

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
