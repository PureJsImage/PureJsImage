import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { citeCommand } from '../src/cli/cite.ts'
import { sheet } from './helpers/cite.ts'

const { signal } = new AbortController()
let folder = ''
const at = (name: string) => join(folder, name)
const table = (high: string) =>
  sheet([
    ['Fan', 72, 700],
    ['Power (W)', 200, 700],
    ['Low', 72, 680],
    ['17.9', 200, 680],
    ['High', 72, 660],
    [high, 200, 660],
    ['Highest', 72, 640],
    ['23.4', 200, 640],
  ])

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'purejsimage-cite-'))
  await writeFile(at('fans.pdf'), table('23.4'))
  await writeFile(at('later.pdf'), table('24.1'))
})
afterAll(() => rm(folder, { recursive: true, force: true }))

describe('purejsimage cite', () => {
  it('writes a picture and a citation that the command opens again', async () => {
    const start = (...args: string[]) => {
      const cli = resolve('src/analysis/measurements/cli.ts')
      const { status, stdout, stderr } = spawnSync(process.execPath, [cli, 'cite', ...args], {
        cwd: folder,
        encoding: 'utf8',
        timeout: 20_000,
      })
      const answer: unknown = JSON.parse(stdout || stderr)
      return { status, answer }
    }
    const name = 'fans-cite-23.4-highest'
    expect(start('fans.pdf', '--find', '23.4', '--near', 'highest')).toEqual({
      status: 0,
      answer: expect.objectContaining({
        found: 'yes',
        picture: `${name}.png`,
        citation: `${name}.json`,
        check: `npx purejsimage cite ${name}.json fans.pdf`,
        places: [
          expect.objectContaining({
            page: 1,
            text: '23.4',
            row: 'Highest',
            headings: ['Power (W)'],
          }),
        ],
      }),
    })
    expect(await citeCommand([at(`${name}.json`), at('fans.pdf')], signal)).toMatchObject({
      same: 'yes',
    })
    expect((await readFile(at(`${name}.png`))).subarray(1, 4).toString()).toBe('PNG')
  })

  it('takes the names of a value in place of the value', async () => {
    const output = ['--output', at('all.png')]
    const args = [at('fans.pdf'), '--row', 'High', '--heading', 'power', '--output', at('high.png')]
    expect(await citeCommand(args, signal)).toMatchObject({
      found: 'yes',
      reason: '"23.4" stands on page 1 in the row "High" under "Power (W)".',
      places: [{ text: '23.4', row: 'High', headings: ['Power (W)'], value: { value: 23.4 } }],
    })
    const citation = at('high.json')
    expect(await citeCommand([citation, at('fans.pdf')], signal)).toMatchObject({ same: 'yes' })
    expect(JSON.parse(await readFile(citation, 'utf8'))).toMatchObject({
      row: 'High',
      heading: 'power',
    })
    // The same names stand beside another value.
    expect(await citeCommand([citation, at('later.pdf')], signal)).toMatchObject({ same: 'no' })
    const several = await citeCommand([at('fans.pdf'), '--heading', 'power', ...output], signal)
    expect(several).toMatchObject({
      found: 'unclear',
      reason: expect.stringMatching(
        /^3 cells fit on page 1: .* Set --row, or set --near to words/u,
      ),
    })
    await expect(citeCommand([...args, '--find', '23.4'], signal)).rejects.toThrow(
      'Set --find for a value that you know, or --row and --heading',
    )
  })

  it('keeps all places of an unclear answer and checks each one', async () => {
    const output = at('both.jpg')
    const args = [at('fans.pdf'), '--find', '23.4', '--output', output]
    expect(await citeCommand(args, signal)).toMatchObject({
      found: 'unclear',
      reason: expect.stringContaining('Set --near'),
      places: [{ row: 'High' }, { row: 'Highest' }],
    })
    expect((await readFile(output)).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
    // The same question gives the same files, and another one does not replace them.
    await citeCommand(args, signal)
    await expect(citeCommand([...args, '--near', 'highest'], signal)).rejects.toThrow('--overwrite')
    const again = await citeCommand([at('both.json'), at('later.pdf')], signal)
    expect(again).toMatchObject({
      same: 'no',
      exitCode: 1,
      citations: [{ same: 'no' }, { same: 'unclear' }],
    })
  })

  it('shows the readable rows of a cut photo on request', async () => {
    const photo = await readFile('tests/fixtures/pdf/ycck-none.jpg')
    await writeFile(at('cut.jpg'), photo.subarray(0, photo.length / 2))
    const args = [at('cut.jpg'), '--region', '0,0,40,40', '--output', at('cut.png'), '--overwrite']
    await expect(citeCommand(args, signal)).rejects.toThrow()
    const seen = await citeCommand([...args, '--tolerant-decoding', 'partial'], signal)
    expect(seen).toMatchObject({ check: expect.stringMatching(/ --tolerant-decoding partial$/u) })
  })

  it('gives a damaged citation of a list its own answer', async () => {
    await citeCommand([at('fans.pdf'), '--find', '17.9', '--output', at('low.png')], signal)
    const good: unknown = JSON.parse(await readFile(at('low.json'), 'utf8'))
    const save = (...list: readonly unknown[]) => writeFile(at('list.json'), JSON.stringify(list))
    const args = [at('list.json'), at('fans.pdf')]
    await save({ citation: 1 }, good)
    expect(await citeCommand(args, signal)).toMatchObject({
      same: 'unclear',
      exitCode: 2,
      citations: [
        { same: 'unclear', reason: expect.stringContaining('This citation is damaged') },
        { same: 'yes' },
      ],
    })
    await save({ citation: 1 }, { citation: 1 })
    await expect(citeCommand(args, signal)).rejects.toThrow('This citation is damaged')
  })

  it('prints no letters that change a terminal', async () => {
    await citeCommand([at('fans.pdf'), '--find', '17.9', '--output', at('safe.png')], signal)
    const citation = JSON.parse(await readFile(at('safe.json'), 'utf8'))
    citation.file.name = 'a\u202eb\u009bc'
    await writeFile(at('safe.json'), JSON.stringify(citation))
    const cli = resolve('src/analysis/measurements/cli.ts')
    for (const args of [
      ['safe.json', 'fans.pdf'],
      ['missing\u202e.pdf', '--find', '17.9'],
    ]) {
      const { stdout, stderr } = spawnSync(process.execPath, [cli, 'cite', ...args], {
        cwd: folder,
        encoding: 'utf8',
        timeout: 20_000,
      })
      expect(stdout + stderr).not.toMatch(/[\u007f-\u009f\p{Bidi_Control}]/u)
      // It is still JSON, and the name is in it.
      expect(JSON.stringify(JSON.parse(stdout || stderr))).toMatch(/\u202e|u202e/u)
    }
  })

  it('says how to correct a call', async () => {
    const pdf = at('fans.pdf')
    const wrong = async (message: string, ...args: string[]) =>
      expect(citeCommand(args, signal)).rejects.toThrow(message)
    await wrong('Give --find TEXT', pdf)
    await wrong('Did you mean --region?', pdf, '--zoom', '1,2,3,4')
    await wrong('Name the document too', at('both.json'))
    await wrong('Leave out --page', at('both.json'), pdf, '--page', '1')
    await wrong('is no JSON', pdf, pdf)
    await wrong('from 1 through 1', pdf, '--find', '23.4', '--page', '9')
    await writeFile(at('other.json'), '{"name":"other"}')
    await wrong('This is no citation.', at('other.json'), pdf)
    expect(await citeCommand([pdf, '--find', '99.9'], signal)).toMatchObject({ found: 'no' })
  })
})

describe('purejsimage cite with a number', () => {
  const map = 'tests/fixtures/scientific-containers/raman.wdf'
  const request = 'examples/verified-measurements/raman.json'

  it('prints the number, and the exit code says whether the file still gives it', async () => {
    const output = at('ratio.png')
    const args = [map, '--measure', request, '--point', '2,1', '--output', output]
    expect(await citeCommand(args, signal)).toMatchObject({
      found: 'yes',
      reason: 'The peak ratio at this pixel is 3.',
      places: [{ value: { kind: 'peak-ratio', value: 3, unit: '1', valid: 1, missing: 0 } }],
    })
    const again = [at('ratio.json'), map]
    const same = await citeCommand(again, signal)
    expect(same).toMatchObject({ same: 'yes', checks: { value: true }, value: { value: 3 } })
    expect(same).not.toHaveProperty('exitCode')
    const citation = JSON.parse(await readFile(at('ratio.json'), 'utf8'))
    citation.value.value = 3.1
    await writeFile(at('ratio.json'), JSON.stringify(citation))
    expect(await citeCommand(again, signal)).toMatchObject({
      same: 'no',
      exitCode: 1,
      reason: expect.stringContaining('"value" is 3.1 in the citation, and this file gives 3.'),
      value: { value: 3 },
    })
  })

  it('takes a program, and names the files after the question', async () => {
    const cli = resolve('src/analysis/measurements/cli.ts')
    await writeFile(at('raman.wdf'), await readFile(map))
    await writeFile(at('bright.json'), '{"version":1,"steps":[{"statistics":{}}]}')
    const args = ['--at', 'shift=1', '--measure', './bright.json', '--column', 'count']
    const { stdout, stderr } = spawnSync(process.execPath, [cli, 'cite', 'raman.wdf', ...args], {
      cwd: folder,
      encoding: 'utf8',
      timeout: 20_000,
    })
    expect(JSON.parse(stdout || stderr)).toMatchObject({
      citation: 'raman-cite-shift1-bright-count.json',
      places: [{ value: { kind: 'table', value: 6, column: 'count', rows: 1 } }],
    })
  })

  it('says how to correct a call for a number', async () => {
    const wrong = async (message: string, ...args: string[]) =>
      expect(citeCommand([map, ...args], signal)).rejects.toThrow(message)
    await wrong('Did you mean --measure REQUEST.json?', '--request', request)
    await wrong('Did you mean --measure mean?', '--mean')
    await wrong('Use --point X,Y', '--point', '3')
    await wrong('Use --measure mean, minimum, maximum', '--measure', 'median')
    await wrong('This JSON has no "operation" and no "steps"', '--measure', '{"a":1}')
    await wrong('Set --point or ', '--point', '0,0', '--region', '0,0,1,1')
    await wrong('Leave out --point', at('ratio.json'), '--point', '0,0')
  })
})
