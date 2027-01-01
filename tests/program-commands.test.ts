import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { blocksCommand } from '../src/blocks/cli/blocks.ts'
import { lookCommand } from '../src/blocks/cli/look.ts'
import { runCommand } from '../src/blocks/cli/run.ts'
import { compareCommand } from '../src/blocks/compare/cli.ts'
import { commandArguments, nearest } from '../src/cli/arguments.ts'
import { commandHelp, commandList, commandOf, runsProgram } from '../src/cli/help.ts'
import { convertFlags } from '../src/convert/command.ts'
import { convertCommand } from '../src/convert/cli.ts'
import { selectionCommand } from '../src/inspect/action-cli.ts'
import { scanCommand } from '../src/inspect/scan-cli.ts'
import { viewCommand } from '../src/view/cli.ts'
import { comparePair } from './helpers/compare-pair.ts'
import { twoPages } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { pixels } from './helpers/second-image.ts'

const { signal } = new AbortController()
const [width, height] = [24, 16]
/** `count` bright squares of 2 by 3 pixels on black, as bytes without a header. */
function squares(count: number) {
  const data = new Uint8Array(width * height)
  for (let square = 0; square < count; square++)
    for (let row = 4; row < 7; row++)
      data.fill(200, row * width + 2 * square + 1, row * width + 2 * square + 2)
  return data
}
const pgm = (count: number) =>
  Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), squares(count)])

const start = (...args: string[]) =>
  spawnSync(process.execPath, ['src/analysis/measurements/cli.ts', ...args], {
    encoding: 'utf8',
    timeout: 15_000,
  })

describe('commands for programs', () => {
  let folder = ''
  const at = (name: string) => join(folder, name)
  const run = (program: string, ...args: string[]) => runCommand([at(program), ...args], signal)
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-program-'))
    await mkdir(at('plates'))
    const program = (steps: readonly unknown[], more = {}) =>
      JSON.stringify({ version: 1, ...more, steps })
    const cells = [{ threshold: { above: 100 }, name: 'marks' }, { objects: {} }]
    const envi = `ENVI\nsamples = ${width}\nlines = ${height}\nbands = 2\nheader offset = 0\nfile type = ENVI Standard\ndata type = 1\ninterleave = bsq\nbyte order = 0\n`
    await Promise.all(
      Object.entries({
        'cells.json': program(cells, { outputs: { cells: { from: 'marks', format: 'webp' } } }),
        'few.json': program([...cells, { expect: { rows: { max: 3 } } }]),
        'gray.json': program([{ blur: { sigma: 1 } }]),
        'broken.json': '{"version": 1,, }',
        'two.pgm': pgm(2),
        'twelve.pgm': pgm(12),
        'plates/a.pgm': pgm(3),
        'plates/b.pgm': pgm(4),
        'plates/bad.pgm': pgm(4).subarray(0, 90),
        'bands.hdr': envi,
        'bands.img': Buffer.concat([squares(1), squares(5)]),
      }).map(([name, data]) => writeFile(at(name), data)),
    )
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))

  it('writes the named outputs from one read', async () => {
    const [table, marks, cells] = [at('t.csv'), at('m.png'), at('c.webp')]
    const outputs = [
      '--out',
      `table=${table}`,
      '--out',
      `marks=${marks}`,
      '--out',
      `cells=${cells}`,
    ]
    const result = await run('cells.json', at('two.pgm'), ...outputs)
    expect(result).toMatchObject({
      exact: true,
      report: expect.stringMatching(/2 objects: 2 found.*\nWrote image\/png, 24 x 16/su),
      outputs: { table: { file: table }, marks: { file: marks, width }, cells: { height } },
      program: { steps: [{}, {}], outputs: { table: {}, marks: {}, cells: {} } },
    })
    expect((await readFile(table, 'utf8')).split('\r\n')).toHaveLength(4)
    expect((await readFile(marks)).subarray(1, 4).toString()).toBe('PNG')
    expect((await readFile(cells)).subarray(8, 12).toString()).toBe('WEBP')
    await expect(run('cells.json', at('two.pgm'), ...outputs)).rejects.toThrow('exists already')
  })

  it('prints the first rows without an output', async () => {
    const result = await run('cells.json', at('twelve.pgm'))
    expect(result).toMatchObject({ rowCount: 12, more: expect.stringContaining('--out table=') })
    expect('rows' in result && result.rows).toHaveLength(10)
    await expect(run('gray.json', at('two.pgm'))).rejects.toThrow('Add --out picture=NEW.png')
  })

  it('makes one table of a folder and lists what failed', async () => {
    const all = at('all.csv')
    const result = await run('cells.json', at('plates'), '--out', `table=${all}`)
    expect(result).toMatchObject({ rowCount: 7, exitCode: 0, failed: [{ file: 'bad.pgm' }] })
    expect((await readFile(all, 'utf8')).split('\r\n')[7]).toMatch(/^b\.pgm,4,/u)
    const files = [at('two.pgm'), at('plates/a.pgm'), at('plates/b.pgm')]
    const few = await run('few.json', ...files)
    expect(few).toMatchObject({ rowCount: 5, exitCode: 3, failed: [{ code: 'EXPECT_FAILED' }] })
    expect(await run('cells.json', at('plates/bad.pgm'), at('none.pgm'))).toMatchObject({
      failed: [{}, { message: expect.stringContaining('There is no file') }],
      exitCode: 1,
    })
    await expect(run('cells.json', ...files, '--out', 'marks=a.png')).rejects.toThrow('one table')
  })

  it('gives the choices of a file with a program that runs', async () => {
    const choice = await run('cells.json', at('bands.hdr'))
    expect(choice).toMatchObject({ status: 'choice-needed', suggested: { steps: [{}, {}] } })
    if (!('suggested' in choice)) throw Error('Expected a choice')
    await writeFile(at('chosen.json'), JSON.stringify(choice.suggested))
    expect(await run('chosen.json', at('bands.hdr'))).toMatchObject({ rowCount: 1 })
    expect(await run('cells.json', at('bands.hdr'), '--channel', '1')).toMatchObject({
      rowCount: 5,
      program: { open: { channel: 1 } },
    })
    const each = await run('cells.json', at('bands.hdr'), '--each', 'channel', '--channel', '0')
    expect(each).toMatchObject({ rowCount: 6 })
  })

  it('takes every limit from a file, also the one for drawing a page', async () => {
    const limits = ['--limits', at('limits.json')]
    const set = (values: object) => writeFile(at('limits.json'), JSON.stringify(values))
    await writeFile(at('drawn.pdf'), pageFile('10 10 m 10 90 90 90 90 10 c h f'))
    let made = 0
    const picture = () => at(`limits-${made++}.png`)
    const view = () =>
      viewCommand([at('drawn.pdf'), '--page', '1', '--out', picture(), ...limits], signal)
    const commands = {
      view,
      look: () => lookCommand([at('gray.json'), at('two.pgm'), picture(), ...limits], signal),
      run: () => run('cells.json', at('two.pgm'), ...limits),
    }
    for (const [name, command] of Object.entries(commands)) {
      for (const enough of [
        { maxInputBytes: 100_000_000 },
        { maxPageSteps: 2_000_000_000, maxWorkingBytes: 536_870_912 },
      ]) {
        await set(enough)
        expect(await command(), name).toMatchObject({ schemaVersion: 1 })
      }
      await set({ maxSteps: 1 })
      await expect(command(), name).rejects.toThrow('Unknown limit "maxSteps"')
    }
    await set({ maxPageSteps: 1 })
    await expect(view()).rejects.toThrow('work limit of 1 drawing steps')
  })

  it('takes a page of a PDF in place of the figure in the program', async () => {
    const figure = { version: 1, open: { dataset: 0 }, steps: [{ statistics: {} }] }
    await writeFile(at('figure.json'), JSON.stringify(figure))
    await writeFile(at('two.pdf'), twoPages())
    const page = await run('figure.json', at('two.pdf'), '--page', '2')
    expect(page).toMatchObject({ program: { open: { page: 2 } } })
    expect(page).not.toHaveProperty('program.open.dataset')
    const looked = await lookCommand(
      [at('figure.json'), at('two.pdf'), at('page.png'), '--page', '2'],
      signal,
    )
    expect(looked).toMatchObject({ output: at('page.png') })
    await expect(
      compareCommand([at('two.pdf'), at('two.pdf'), '--page', '2'], signal),
    ).resolves.toMatchObject({ different: 0 })
  })

  it('names flags in the notes of copies and gives the version of the JSON', async () => {
    await mkdir(at('same'))
    for (const name of ['a', 'b', 'c']) await writeFile(at(`same/${name}.pgm`), pgm(5))
    const asked = start('copies', at('same'), '--of', at('same/a.pgm'), '--max-checks', '1')
    expect(JSON.parse(asked.stdout)).toMatchObject({
      schemaVersion: 1,
      notes: [
        expect.stringContaining('Set --max-checks to 3 to check more'),
        expect.stringContaining('Use --sheet NEW.png'),
      ],
    })
    const found = start('locate', at('two.pgm'), at('twelve.pgm'))
    expect(JSON.parse(found.stdout)).toMatchObject({
      schemaVersion: 1,
      answer: 'unclear',
      reason: expect.stringMatching(/ Use --sheet NEW\.png to check this by eye\.$/u),
    })
    const sheet = at('found.png')
    const seen = start('locate', at('two.pgm'), at('twelve.pgm'), '--sheet', sheet)
    expect(JSON.parse(seen.stdout)).toMatchObject({ answer: 'unclear', sheet })
    expect(JSON.parse(seen.stdout).reason).not.toContain('--sheet')
    await pixels({ data: new Uint8Array(await readFile(sheet)), steps: [] })
  })

  it('draws every step', async () => {
    const output = at('look.png')
    const look = (...args: string[]) =>
      lookCommand([at('cells.json'), at('two.pgm'), ...args], signal)
    const { panels, report, ...result } = await look(output).then((made) => {
      if (!('panels' in made)) throw Error('Expected a picture')
      return made
    })
    expect(panels.map(({ block }) => block)).toEqual(['open', 'threshold', 'objects'])
    expect(report).toContain('2 objects: 2 found')
    const bytes = await readFile(output)
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([result.width, result.height])
    expect(await look(at('one.png'), '--step', 'marks')).toMatchObject({ panels: [{ step: 1 }] })
    await expect(look(at('one.jpg'))).rejects.toThrow('in .png')
  })

  it('describes the blocks', async () => {
    const list = await blocksCommand([])
    expect('commands' in list && list.commands).toContain('region: Keep a rectangle.')
    expect(await blocksCommand(['split'])).toMatchObject({ name: 'split', parameters: {} })
    expect(await blocksCommand(['erode'])).toMatchObject({
      name: 'morphology',
      note: expect.stringContaining('"operation":"erode"'),
    })
    await expect(blocksCommand(['treshold'])).rejects.toThrow('Did you mean threshold?')
  })

  it('names a wrong flag of every command and the nearest one', async () => {
    const wrong = async (made: Promise<unknown>, message: string) =>
      expect(made).rejects.toThrow(message)
    const files = [at('two.pgm'), at('new.jpg')]
    await wrong(
      convertCommand([...files, '--widht', '3'], signal),
      'Unknown flag --widht. Did you mean --width?',
    )
    await wrong(convertCommand([...files, '--width'], signal), '--width needs a value.')
    await wrong(convertCommand([...files, '--width', '--fit', 'cover'], signal), '--width needs')
    await wrong(convertCommand([...files, '--lossless=1'], signal), '--lossless takes no value.')
    await wrong(compareCommand([...files, '--outptu', 'a.png'], signal), 'mean --output?')
    await wrong(scanCommand([folder, '--resum'], signal), 'Did you mean --resume?')
    await wrong(selectionCommand('preview', [...files, '--pallete', 'a'], signal), '--palette?')
    await wrong(selectionCommand('extract', [...files, '--widht', '3'], signal), 'extract --help')
    await wrong(selectionCommand('extract', [...files, '--width', '3'], signal), 'does not take')
    const hint = 'Use --out NAME=FILE, such as --out'
    for (const [flag, name, example] of [
      ['--ouput', 'x.csv', 'table=x.csv'],
      ['--output', 'x.webp', 'picture=x.webp'],
      ['--output', '', 'table=cells.csv'],
    ] as const)
      await wrong(
        run('cells.json', at('two.pgm'), flag, name),
        `Unknown flag ${flag}. ${hint} ${example}.`,
      )
    await wrong(run('cells.json', at('two.pgm'), '--output=x.json'), `${hint} table=x.json.`)
    await wrong(run('cells.json', at('two.pgm'), '--inptu', 'a=b.tif'), 'Did you mean --input?')
    await wrong(lookCommand([...files, '--panelsize', '9'], signal), 'mean --panel-size?')
    await wrong(run('broken.json', at('two.pgm')), 'is not a program. It has to be JSON. Expected')
    await wrong(run('two.pgm', at('cells.json')), 'Put the program before the image.')
    const out = ['--out', 'tabel=a.csv']
    await wrong(run('cells.json', at('two.pgm'), ...out), 'Use cells, marks, table, picture.')
    expect(() => commandOf('convrt')).toThrow('Did you mean convert?')
    expect(() => commandArguments('inspect', ['--fast'], {})).toThrow('purejsimage inspect --help')
    expect(nearest('threads', ['width', 'height'])).toBeUndefined()
  })

  it('reads arguments as parseArgs of Node.js does', () => {
    const options = {
      width: { type: 'string' },
      at: { type: 'string', multiple: true },
      json: { type: 'boolean' },
    } as const
    const words = ['--width', '--width=', '--width=-3', '--at', '--at=z=1', '--json', '--json=1']
    words.push('a.png', '-', '--', '-1', '-w', '--widht', '', '7', '--__proto__')
    let seed = 1
    const next = () => {
      seed = (seed * 48271) % 2147483647
      return seed
    }
    const answer = (parse: () => { values: object; positionals: string[] }) => {
      try {
        const { values, positionals } = parse()
        return { values: { ...values }, positionals }
      } catch {
        return 'refused'
      }
    }
    let read = 0
    for (let turn = 0; turn < 3000; turn++) {
      const args = Array.from({ length: next() % 6 }, () => words[next() % words.length] ?? '')
      const ours = answer(() => commandArguments('view', args, options))
      if (ours !== 'refused') read++
      const theirs = answer(() => parseArgs({ args, options, allowPositionals: true }))
      expect(ours, args.join(' ')).toEqual(theirs)
    }
    expect(read).toBeGreaterThan(500)
  })

  it('lists the commands in short lines, and the flags of one command', () => {
    const { commands } = commandList()
    const first =
      'inspect view text cite look convert run tables evidence copies locate compare blocks'.split(
        ' ',
      )
    expect(commands.slice(0, first.length).map((line) => line.split(' ')[0])).toEqual(first)
    for (const line of commands) expect(line.length).toBeLessThan(90)
    expect(commandHelp('run').commands.filter((line) => line.includes('--plan'))).toHaveLength(2)
    expect(commandHelp('run').commands[0]).toMatch(/^run PROGRAM\.json/u)
    const convert = commandHelp('convert')
      .commands.join(' ')
      .match(/--[a-z0-9-]+/gu)
    expect(new Set(convert)).toEqual(new Set(Object.keys(convertFlags).map((flag) => `--${flag}`)))
  })

  it('tells a program from a measurement plan', () => {
    expect(runsProgram(['cells.json', 'a.tif', '--out', 'table=a.csv'])).toBe(true)
    expect(runsProgram(['--reader', 'wdf', '--input', 'a.wdf', '--plan', 'job.json'])).toBe(false)
    expect(() => runsProgram(['--out', 'table=a.csv', 'cells.json', 'a.tif'])).toThrow(
      'Put the program first',
    )
  })

  it('ends with 3 when an expect step fails', () => {
    const { status, stdout, stderr } = start('run', at('few.json'), at('twelve.pgm'))
    expect([status, stdout]).toEqual([3, ''])
    expect(stderr).toContain('EXPECT_FAILED')
  })
})

describe('compare command', () => {
  const [before, after] = ['page-before.png', 'page-after.png'].map((name) =>
    join('tests/fixtures/program-checks', name),
  )
  if (!before || !after) throw Error('There are no pages')
  let folder = ''
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-compare-'))
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))
  const run = (...args: string[]) => comparePair(args, new AbortController().signal)

  it('prints the numbers and writes one picture', async () => {
    const output = join(folder, 'difference.png')
    const { status, stdout, stderr } = start('compare', before, after, '--output', output)
    expect([status, stderr]).toEqual([0, ''])
    expect(JSON.parse(stdout)).toMatchObject({
      different: 718 / (96 * 72),
      report: expect.stringContaining('1 compare with before: 10.4% of the pixels differ'),
      changes: [
        { x: 10, y: 8, width: 30, height: 12, different: 1 },
        { x: 60, y: 40, width: 21, height: 17 },
        { x: 90, y: 5, width: 1, height: 1 },
      ],
      output,
    })
    const picture = await pixels({ data: new Uint8Array(await readFile(output)), steps: [] })
    expect([picture.width, picture.height]).toEqual([304, 72])
    await expect(run(before, after, '--output', output)).rejects.toThrow('exists already')
    expect(await readdir(folder)).toEqual(['difference.png'])
  })

  it('says which of the two pictures is darker', async () => {
    const page = await sharp({
      create: { width: 160, height: 160, channels: 3, background: '#f0f0f0' },
    })
      .composite([
        {
          input: { create: { width: 90, height: 60, channels: 3, background: '#303030' } },
          left: 40,
          top: 50,
        },
      ])
      .png()
      .toBuffer()
    const [first, second] = [join(folder, 'first.png'), join(folder, 'second.png')]
    await writeFile(first, page)
    await writeFile(second, await sharp(page).linear(0.7, 10).png().toBuffer())
    const { report } = await run(first, second)
    expect(report).toContain(
      'The second picture is darker than the first, and it has less contrast',
    )
    expect(report).toContain('Use --tolerance 0 to count every difference')
  })

  it('shows the places on a sheet, and gives the position of the pictures once', async () => {
    const small = join(folder, 'edited.jpg')
    const photo = 'docs-astro/public/demo-data/app/before.png'
    await sharp('docs-astro/public/demo-data/app/after.png').resize(480).jpeg().toFile(small)
    const plain = await run(photo, small, '--align', 'auto')
    expect(plain).toMatchObject({ scale: expect.any(Number), noise: expect.any(Number) })
    const [first, ...others] = 'changes' in plain ? (plain.changes ?? []) : []
    expect(others).toHaveLength(2)
    expect(Object.keys(first ?? {})).toEqual([
      ...['x', 'y', 'width', 'height', 'different', 'mean', 'largest', 'ciede2000'],
      ...['withX', 'withY', 'withWidth', 'withHeight'],
    ])
    expect(plain.report).toContain('of the second picture')
    expect(plain.report).toMatch(/\nUse --sheet NEW\.png to check this by eye\.$/u)
    const sheet = join(folder, 'sheet.png')
    const { report, ...seen } = await run(photo, small, '--align', 'auto', '--sheet', sheet)
    expect(seen).toMatchObject({ changes: [first, ...others], sheet })
    expect(report).not.toContain('sheet')
    expect((await sharp(sheet).metadata()).format).toBe('png')
    await expect(run(photo, small, '--sheet', sheet)).rejects.toThrow('exists already')
    await expect(run(photo, small, '--sheet', 'a.jpg')).rejects.toThrow('for --sheet')
    const both = join(folder, 'both.png')
    await expect(run(photo, small, '--sheet', both, '--output', both)).rejects.toThrow('two names')
  })

  it('compares one selected part, and gives no rectangles for equal images', async () => {
    const equal = { different: 0, mean: 0, largest: 0, similarity: 1, notes: [] }
    const facts = await run(before, after, '--region', '0,30,50,42')
    expect(facts).toMatchObject({ x: 0, y: 30, width: 50, height: 42, ...equal })
    expect(facts).not.toHaveProperty('changes')
  })

  it('lines up a smaller copy, and takes a tolerance', async () => {
    const small = join(folder, 'small.png')
    const photo = 'docs-astro/public/demo-data/app/harbor.png'
    await convertCommand([photo, small, '--width', '480'], signal)
    const facts = await run(photo, small)
    expect(facts).toMatchObject({ verdict: 'same', similarity: expect.closeTo(1, 1) })
    expect(await run(photo, small, '--align', 'auto')).toEqual(facts)
    expect(facts).not.toHaveProperty('changes')
    const loose = await run(before, after, '--tolerance', '255')
    expect(loose).toMatchObject({ different: 0 })
    await expect(run(before, after, '--align', 'yes')).rejects.toThrow('Use --align auto')
    await expect(run(before, after, '--tolerance', 'few')).rejects.toThrow('--tolerance')
  })

  it('says what it needs', async () => {
    await expect(run(before)).rejects.toThrow('Use purejsimage compare BEFORE AFTER')
    await expect(run(before, after, '--output', 'a.jpg')).rejects.toThrow('new .png name')
    await expect(run(before, after, '--channel', '0', '--channel', '1')).rejects.toThrow(
      'Duplicate --channel',
    )
  })
})

it('rejects an output that names the program or job before reading malformed JSON', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'job-'))
  try {
    const job = join(folder, 'broken.json')
    await writeFile(job, '{')
    await expect(runCommand([job, 'missing.png', '--out', `table=${job}`], signal)).rejects.toThrow(
      /broken.json.*exists already/,
    )
    const args = [
      'run',
      '--reader',
      'wdf',
      '--input',
      'missing.wdf',
      '--plan',
      job,
      '--output',
      job,
    ]
    const { command } = await import('../src/analysis/measurements/command.ts')
    await expect(command(args, signal)).rejects.toThrow(/broken.json.*--output/)
  } finally {
    await rm(folder, { recursive: true })
  }
})
