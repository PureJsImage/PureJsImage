import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { textCommand } from '../src/cli/pdf.ts'
import { tablesCommand } from '../src/cli/tables.ts'
import { drawn, sheet } from './helpers/cite.ts'
import { powerReport } from './helpers/merged-table.ts'

const { signal } = new AbortController()
let folder = ''
const at = (name: string) => join(folder, name)
const run = async (...args: string[]) => String(await tablesCommand(args, signal))

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'purejsimage-tables-'))
  await mkdir(at('all'))
  await writeFile(at('lamp.pdf'), powerReport())
  await writeFile(at('all/a.pdf'), powerReport())
  // Texts that a spreadsheet would run as formulas.
  const { words, lines } = drawn([40, 180, 320, 460], 700, [
    ['Test', 'Result', 'Remark'],
    ['=1+1', '12.5', '@SUM\\(A1\\)'],
    ['Standby power', '-3', 'a, "b"'],
    ['Peak power', '14.5', 'none'],
  ])
  await writeFile(at('all/b.pdf'), sheet(words, lines))
  const zeros = drawn([40, 180, 320], 700, [
    ['Test', 'Power', 'Limit'],
    ['No load', '7.70', '2.54'],
    ['Half load', '1,234.50', '3,188'],
    ['Full load', '-23.0', '0.50 W'],
  ])
  await writeFile(at('zeros.pdf'), sheet(zeros.words, zeros.lines))
  await writeFile(at('all/broken.pdf'), 'no PDF')
  await writeFile(at('all/notes.txt'), 'words')
})
afterAll(async () => {
  process.exitCode = 0
  await rm(folder, { recursive: true, force: true })
})

describe('purejsimage tables', () => {
  it('prints a table in few words, with merged cells and doubts', async () => {
    const text = await run(at('lamp.pdf'), '--row', 'Standby power')
    expect(text).toContain('Table 1. Power of the lamp')
    const rows = text.split('\n').filter((line) => line.startsWith('Standby power'))
    expect(rows.map((row) => row.split(' | ').map((cell) => cell.trim()))).toEqual([
      ['Standby power > No load', '412', '433', '398', '500'],
      ['Standby power > Half load', '455', '512', '-', '500 \u2191'],
      ['Standby power > Full load', '(empty)', '487', '530', '500 \u2191'],
    ])
    expect(text).not.toContain('Start current')
  })

  it('writes one table for a folder, and a line for each file that it could not read', async () => {
    const output = at('out/power.csv')
    expect(await tablesCommand([at('all'), '--output', output], signal)).toMatchObject({
      output,
      files: 3,
      tables: 2,
      filesNotRead: 1,
      exitCode: 2,
      notes: ['1 other file is no PDF.'],
    })
    const csv = await readFile(output, 'utf8')
    const [head, ...lines] = csv.replace('\ufeff', '').split('\r\n')
    // The names of the rows stand below their own headings.
    expect(head).toMatch(/^file,page,title,Test,Load,Measured/u)
    expect(head).toContain('Measured (mW) > Unit 2')
    const columns = head?.split(',') ?? []
    const [unit, limit] = ['Measured (mW) > Unit 2', 'Limit (mW)'].map((name) =>
      columns.indexOf(name),
    )
    const half = lines.find((line) => line.includes(',Standby power,Half load,'))?.split(',')
    // The comparison of two columns needs no other tool.
    expect([half?.[unit ?? 0], half?.[limit ?? 0]]).toEqual(['512', '500'])
    expect(half?.[columns.indexOf('unit of numbers')]).toBe('mW')
    expect(lines.find((line) => line.startsWith('broken.pdf'))).toMatch(/PDF/u)
    // No cell starts with a letter that a spreadsheet takes for a formula. A number can.
    expect(csv).not.toMatch(/(?:^|,|")[=@](?!")/mu)
    expect(csv).toContain("'=1+1")
    expect(csv).toContain('"a, ""b"""')
  })

  it('keeps the zeros of a printed number', async () => {
    const [, ...lines] = (await run(at('zeros.pdf'), '--csv')).split('\r\n')
    const cells = lines.map((line) => line.split(',').slice(1, 4))
    expect(cells.slice(0, 3)).toEqual([
      ['No load', '7.70', '2.54'],
      ['Half load', '1234.50', '3188'],
      ['Full load', '-23.0', '0.50'],
    ])
  })

  it('writes a long note once when several lines have it', async () => {
    const lines = (await run(at('zeros.pdf'), '--csv')).split('\r\n')
    expect(lines.filter((line) => line.includes(',no,'))).toHaveLength(3)
    expect(lines.filter((line) => line.includes('[1]'))).toHaveLength(4)
    expect(lines.at(-1)).toMatch(/^,+"?\[1\] The names for this row and column are not sure/u)
  })

  it('writes a picture for each row', async () => {
    const pictures = at('pictures')
    const text = await run(at('lamp.pdf'), '--row', 'Half load', '--pictures', pictures)
    const [name, ...others] = await readdir(pictures)
    expect([name, others]).toEqual(['p1-t1-r1.png', []])
    expect(text).toContain('p1-t1-r1.png')
    await expect(run(at('lamp.pdf'), '--pictures', pictures)).rejects.toThrow(/has files already/u)
  })

  it('gives the answer of the library as JSON', async () => {
    const { files }: { files: readonly { tables: readonly unknown[] }[] } = JSON.parse(
      await run(at('lamp.pdf'), '--json', '--heading', 'Limit'),
    )
    expect(files).toMatchObject([
      { file: 'lamp.pdf', tables: [{ page: 1, rows: [{}, {}, {}, {}] }] },
    ])
  })

  it('says which flags are wrong', async () => {
    await expect(run()).rejects.toThrow(/purejsimage tables FILE/u)
    await expect(run(at('lamp.pdf'), '--csv', '--json')).rejects.toThrow(/--csv or --json/u)
    await expect(run(at('all'), '--page', '1')).rejects.toThrow(/one file/u)
    await expect(run(at('lamp.pdf'), '--output', at('x.png'))).rejects.toThrow(/\.csv or \.json/u)
    await expect(run(at('lamp.pdf'), '--max-tokens', '100')).rejects.toThrow(/--pictures/u)
  })
})

describe('purejsimage text', () => {
  const notes = async (file: string) => {
    const written: string[] = []
    const { write } = process.stderr
    process.stderr.write = (text) => written.push(String(text)) > 0
    try {
      await textCommand([file, '--page', '1'], signal)
    } finally {
      process.stderr.write = write
    }
    return written.join('')
  }

  it('names the command tables when the page has a table', async () => {
    await writeFile(at('plain.pdf'), sheet([['The lamp was on for an hour.', 72, 700]]))
    expect(await notes(at('lamp.pdf'))).toMatch(/purejsimage tables \S*lamp\.pdf --page 1/u)
    expect(await notes(at('plain.pdf'))).not.toMatch(/purejsimage tables/u)
  })
})
