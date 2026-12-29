import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { checkCitation } from '../src/cite/index.ts'
import { answered, refused } from '../src/cli/answer.ts'
import { citeCommand } from '../src/cli/cite.ts'
import { textCommand } from '../src/cli/pdf.ts'
import {
  type CommandFiles,
  type CommandOptions,
  commandNames,
  runCommand,
} from '../src/command/index.ts'
import { convertCommand } from '../src/convert/cli.ts'
import { openImage } from '../src/index.ts'
import { inspectCommand } from '../src/inspect/cli.ts'
import { viewCommand } from '../src/view/cli.ts'
import { twoPages } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { png, sceneRaster, tiff } from './support/programs/files.ts'

const { signal } = new AbortController()
let folder = ''
const inputs = new Map<string, Uint8Array>()

/** A shell with these files. Folders are the parts of the names. */
function shell(given: Iterable<readonly [string, Uint8Array]> = inputs) {
  const all = new Map(given)
  const files: CommandFiles = {
    async stat(path) {
      const data = all.get(path)
      if (data) return { bytes: data.length, folder: false }
      const inside = path.endsWith('/') ? path : `${path}/`
      return [...all.keys()].some((name) => name.startsWith(inside))
        ? { bytes: 0, folder: true }
        : undefined
    },
    async read(path) {
      const data = all.get(path)
      if (!data) throw Error(`ENOENT: no such file or directory, open '${path}'`)
      return data
    },
    async list(path) {
      const names = [...all.keys()].filter((name) => name.startsWith(path))
      return [
        ...new Set(names.map((name) => name.slice(path.length).split('/').find(Boolean) ?? '')),
      ]
    },
    async write(path, data) {
      all.set(path, data)
    },
  }
  const run = (args: readonly string[], options?: CommandOptions) =>
    runCommand(args, files, options)
  return { all, files, run }
}

const fixtures = join(import.meta.dirname, 'fixtures')
const zarr = join(fixtures, 'scientific-ome-zarr/idr0062-6001240-v0.4')

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'command-'))
  const words = pageFile(
    '1 0 0 rg 0 0 20 20 re f BT /F 10 Tf 10 80 Td (Figure 3) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
  )
  for (const [name, data] of [
    ['photo.png', png(sceneRaster('uint8', 40, 30, 3)).bytes],
    ['numbers.tif', tiff(sceneRaster('uint16', 40, 30, 1))],
    ['page.pdf', words],
    ['paper.pdf', twoPages()],
  ] as const) {
    inputs.set(join(folder, name), data)
    await writeFile(join(folder, name), data)
  }
  for (const name of ['signal.hdr', 'signal.bin']) {
    const path = join(fixtures, 'measurement-envi', name)
    inputs.set(path, await readFile(path))
  }
  for (const entry of await readdir(zarr, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name)
      inputs.set(path, await readFile(path))
    }
})
afterAll(() => rm(folder, { recursive: true }))

/** What the command line prints for the same arguments, with the name it has in another shell. */
async function commandLine([name, ...args]: readonly string[]) {
  const work = {
    inspect: () => inspectCommand(args[0] ?? '', {}, signal),
    view: () => viewCommand(args, signal),
    text: () => textCommand(args, signal),
    cite: () => citeCommand(args, signal),
    convert: () => convertCommand(args, signal),
  }[name ?? '']
  const named = (text: string) => text.replaceAll('npx purejsimage', 'purejsimage')
  try {
    const { stdout, exitCode } = answered((await work?.()) ?? '', args, basename)
    return { stdout: named(stdout), exitCode }
  } catch (error) {
    const { stderr, exitCode } = refused(error, args, basename, false, 'unknown')
    return { stdout: '', stderr: named(stderr), exitCode }
  }
}

it('gives the answers and files of the command line', async () => {
  const { all, run } = shell()
  const at = (name: string) => join(folder, name)
  await mkdir(at('out'))
  const chosen = ['view', zarr, '--dataset', '0', '--at', 'z=118', '--channel', '1']
  const cases: [args: string[], output?: string | undefined, exitCode?: number][] = [
    [['inspect', at('photo.png')]],
    [['inspect', at('paper.pdf')]],
    [['inspect', join(fixtures, 'measurement-envi/signal.hdr')]],
    [['inspect', zarr]],
    [['view', at('photo.png'), '--output', at('out/photo.png')], at('out/photo.png')],
    [['view', at('photo.png'), '--zoom', '4,4,10,8', '--output', at('out/z.jpg')], at('out/z.jpg')],
    [['view', zarr], undefined, 2],
    [[...chosen, '--output', at('out/zarr.png')], at('out/zarr.png')],
    [
      ['view', at('page.pdf'), '--fonts', 'none', '--output', at('out/page.png')],
      at('out/page.png'),
    ],
    [['text', at('page.pdf'), '--fonts', 'none']],
    [['text', at('page.pdf'), '--fonts', 'none', '--json']],
    [
      ['cite', at('page.pdf'), '--find', '3', '--fonts', 'none', '--output', at('out/3.png')],
      at('out/3.png'),
    ],
    [['cite', at('out/3.json'), at('page.pdf'), '--fonts', 'none']],
    [['cite', at('out/3.json'), at('photo.png')], undefined, 1],
    [
      ['cite', at('photo.png'), '--region', '4,4,10,8', '--output', at('out/part.png')],
      at('out/part.json'),
    ],
    [['convert', at('photo.png'), at('out/a.webp'), '--width', '20'], at('out/a.webp')],
    [['convert', at('numbers.tif'), at('out/a.npy')], at('out/a.npy')],
    [['convert', at('numbers.tif'), at('out/a.zarr.zip')], at('out/a.zarr.zip')],
    [['convert', zarr, at('out/a.png')], undefined, 2],
    [['convert', at('photo.png'), at('out/a.webp')], undefined, 1],
    [['convert', at('photo.png'), at('out/b.webp'), '--widht', '20'], undefined, 1],
    [['view', at('paper.pdf')], undefined, 2],
    [['view', at('missing.png')], undefined, 1],
    [['text', at('photo.png')], undefined, 1],
  ]
  for (const [args, output, exitCode = 0] of cases) {
    const theirs = await commandLine(args)
    const ours = await run(args)
    if (args[0] === 'inspect') {
      // The command line suggests commands that are not here.
      const { next: _next, message: _message, can: every, ...facts } = JSON.parse(theirs.stdout)
      const { next, message: _said, can, ...found } = JSON.parse(String(ours.stdout))
      expect(found, args.join(' ')).toEqual(facts)
      // There, `text` reads a whole file. Here it takes one page.
      const here = every
        .filter(({ name }: { name: string }) => /^(?:view|text|cite)$/u.test(name))
        .map((entry: { name: string }) =>
          entry.name === 'text'
            ? { ...entry, command: expect.stringMatching(/ --page \d+ --json$/u) }
            : entry,
        )
      expect(can, args.join(' ')).toEqual(here)
      for (const { command, reason } of can) {
        if (reason) continue
        // The example measurement is one quoted JSON argument.
        const typed = command.split(' ').map((arg: string) => arg.replace(/^'|'$/gu, ''))
        expect(typed.shift()).toBe('purejsimage')
        expect((await run(typed)).exitCode, command).toBe(0)
      }
      const [name = '', ...flags] = next.map((arg: string) => (arg === 'INPUT' ? args[1] : arg))
      const output = name === 'convert' ? [] : ['--output', 'next.png']
      expect((await run([name, ...flags, ...output])).exitCode, next.join(' ')).toBe(0)
      all.delete('next.png')
      continue
    }
    expect(ours, args.join(' ')).toMatchObject(theirs)
    expect(ours.exitCode, `${args.join(' ')} ${ours.stderr}`).toBe(exitCode)
    if (output) {
      const mine = all.get(output) ?? Buffer.of()
      const written = await readFile(output)
      const same = (a: Uint8Array, b: Uint8Array) => expect(Buffer.compare(a, b), output).toBe(0)
      if (!/png|zip/u.test(output)) same(mine, written)
      else {
        // The bytes are packed in another way.
        const options = { name: basename(output) }
        const a = await openImage(mine, options).pixels()
        const b = await openImage(written, options).pixels()
        expect([a.width, a.height]).toEqual([b.width, b.height])
        same(new Uint8Array(a.data.buffer), new Uint8Array(b.data.buffer))
      }
    }
  }
})

it('reads piped bytes and pipes the new file on', async () => {
  const { all, run } = shell()
  const photo = inputs.get(join(folder, 'photo.png')) ?? Buffer.of()
  const pdf = inputs.get(join(folder, 'page.pdf')) ?? Buffer.of()
  const names = [...all.keys()]

  const inspected = await run(['inspect', '-'], { stdin: photo })
  expect(JSON.parse(String(inspected.stdout))).toMatchObject({ format: 'PNG' })
  expect((await run(['text', '-'], { stdin: pdf })).stdout).toBe('Figure 3\n')

  const piped = await run(['convert', '-', '-', '--format', 'webp'], { stdin: photo })
  expect(piped.exitCode).toBe(0)
  expect(Buffer.from(piped.stdout).subarray(8, 12).toString()).toBe('WEBP')
  expect(piped.stderr).toBe('')
  // Tell on the error output what the new file lost.
  const cube = join(fixtures, 'measurement-envi/signal.hdr')
  const lossy = await run(['convert', cube, '-', '--format', 'png', '--channel', '0'])
  expect(Buffer.from(lossy.stdout).toString('latin1', 1, 4)).toBe('PNG')
  expect(JSON.parse(lossy.stderr).changes).not.toHaveLength(0)
  expect([...all.keys()]).toEqual(names)

  // A page of a PDF is found by its bytes, because there is no name.
  const viewed = await run(['view', '-'], { stdin: pdf })
  expect(viewed.exitCode, viewed.stderr).toBe(0)
  expect(String(viewed.stdout)).toContain('purejsimage view -')
  expect([...all.keys()].slice(names.length)).toEqual(['stdin-view.png'])

  // An open choice must not end up in the file of `> a.png`.
  const choice = await run(['convert', zarr, '-', '--format', 'png'])
  expect(choice).toMatchObject({ stdout: '', exitCode: 2 })
  expect(JSON.parse(choice.stderr)).toMatchObject({ status: 'choice-needed' })
  const missing = await run(['inspect', '-'])
  expect(missing).toMatchObject({ stdout: '', exitCode: 1 })
  expect(missing.stderr).toContain('cat FILE | purejsimage COMMAND -')
})

it('cites a value in a piped file, and opens the piped citation again', async () => {
  const { all, run } = shell()
  const pdf = inputs.get(join(folder, 'page.pdf')) ?? Buffer.of()
  const found = await run(['cite', '-', '--find', 'Figure 3'], { stdin: pdf })
  expect(found.exitCode, found.stderr).toBe(0)
  const { picture, citation, check } = JSON.parse(String(found.stdout))
  expect([picture, citation]).toEqual(['stdin-cite-Figure-3.png', 'stdin-cite-Figure-3.json'])
  expect(check).toBe('purejsimage cite stdin-cite-Figure-3.json -')
  const saved = all.get(citation) ?? Buffer.of()
  expect(checkCitation(new TextDecoder().decode(saved)).file.bytes).toBe(pdf.length)

  const same = await run(['cite', '-', join(folder, 'page.pdf')], { stdin: saved })
  expect(JSON.parse(String(same.stdout))).toMatchObject({ same: 'yes' })
  expect(same.exitCode).toBe(0)
  const other = await run(['cite', citation, join(folder, 'paper.pdf')])
  expect(JSON.parse(String(other.stdout))).toMatchObject({ same: 'no' })
  expect(other.exitCode).toBe(1)
})

const message = ({ stderr }: { stderr: string }): string => JSON.parse(stderr).error.message

it('says what there is when a command, flag or file is not there', async () => {
  const { run } = shell()
  const photo = join(folder, 'photo.png')
  const page = join(folder, 'page.pdf')
  for (const [args, text] of [
    [[], 'Choose inspect, view, text, cite, convert. Use purejsimage --help.'],
    [
      ['compare', photo, photo],
      'This shell has no "compare". It has inspect, view, text, cite, convert.',
    ],
    [['veiw', photo], 'Unknown command "veiw". Did you mean view?'],
    [['identify', photo], 'Commands: inspect, view, text, cite, convert.'],
    [
      ['view', photo, '--output', 'a.jpg', '--output', 'b.jpg'],
      'Duplicate --output. Keep only one.',
    ],
    [['inspect', photo, '--pge', '1'], 'Unknown flag --pge. Did you mean --page?'],
    [['inspect', photo, page], 'Unexpected'],
    [['view', photo, '--limits', 'a.json'], 'There is no --limits here.'],
    [['text', page, '--fonts', '/usr/share/fonts'], 'There are no font folders here.'],
    [['view', 'https://example.com/a.png'], 'This command does not use the network.'],
    [['view', folder], 'is a folder, but not a Zarr store. Select one file.'],
    [['convert', photo, 'a.zarr'], 'End the output name in .zarr.zip.'],
    [['convert', photo, `${folder}/`, '--format', 'png'], 'is a folder. Choose a name'],
  ] as const) {
    const answer = await run(args)
    expect(answer, args.join(' ')).toMatchObject({ stdout: '', exitCode: 1 })
    expect(message(answer)).toContain(text)
    expect(answer.stderr.trim()).not.toContain('\n')
  }
})

it('gives a flag that shows the readable rows of a damaged JPEG', async () => {
  const photo = await readFile(join(fixtures, 'pdf/ycck-none.jpg'))
  const { run } = shell([['cut.jpg', photo.subarray(0, photo.length / 2)]])
  const args = ['convert', 'cut.jpg', 'partial.png']
  const first = await run(args)
  expect(first.exitCode).toBe(1)
  expect(message(first)).toContain('Add --tolerant-decoding partial')
  const next = await run([...args, '--tolerant-decoding', 'partial'])
  expect(next.exitCode, next.stderr).toBe(0)
  expect(JSON.parse(String(next.stdout))).toMatchObject({
    changes: expect.arrayContaining([expect.objectContaining({ code: 'SOURCE_SHORTENED' })]),
  })
})

it('checks the citation written by the first help example', async () => {
  const pdf = await readFile('docs-astro/public/demo-data/app/pdf/sample.pdf')
  const { run } = shell([['report.pdf', pdf]])
  const help = String((await run(['cite', '--help'])).stdout)
  expect(help).toContain('A search exits 0 even for no or unclear')
  for (const [value, found] of [
    ['99.99999', 'no'],
    ['0.63', 'unclear'],
  ] as const) {
    const answer = await run(['cite', 'report.pdf', '--find', value])
    expect(answer.exitCode, answer.stderr).toBe(0)
    expect(JSON.parse(String(answer.stdout))).toMatchObject({ found })
  }
  const examples = help.split('\n').filter((line) => line.startsWith('Example: purejsimage cite '))
  const invoke = (line = '') => run(line.split(' ').slice(2))
  const first = await invoke(examples[0])
  expect(first.exitCode, first.stderr).toBe(0)
  const again = await invoke(examples.at(-1))
  expect(again.exitCode, again.stderr).toBe(0)
  expect(JSON.parse(String(again.stdout))).toMatchObject({ same: 'yes' })
})

it('lists the flags that a command takes, in a few lines', async () => {
  const { run } = shell()
  const list = String((await run(['--help'])).stdout)
  expect(list.split('\n').length).toBeLessThan(9)
  for (const name of commandNames) {
    expect(list).toContain(`${name} `)
    const help = String((await run([name, '--help'])).stdout)
    if (name === 'convert') expect(help).toContain('--tolerant-decoding partial')
    expect(help.length, name).toBeLessThan(1800)
    expect(help).not.toMatch(/URL|--fonts|--limits|--words|--hidden/u)
    const flags = new Set(Array.from(help.matchAll(/--[a-z][a-z0-9-]*/gu), String))
    expect(flags.size).toBeGreaterThan(0)
    // A flag that is known fails later than at its name.
    for (const flag of flags)
      expect((await run([name, 'missing', 'out.png', `${flag}=1`])).stderr).not.toContain('Unknown')
  }
  expect((await run(['--version'])).stdout).toMatch(/^\d+\.\d+\.\d+/u)
})

it('keeps the limits of the host and ends damaged files with one line', async () => {
  const photo = join(folder, 'photo.png')
  const { all, files, run } = shell()
  const small = await run(['inspect', photo], { limits: { maxInputBytes: 100 } })
  expect(message(small)).toContain('this shell opens files up to 100 bytes')
  expect(JSON.parse(small.stderr).error.details).toEqual({
    stage: 'open',
    limit: 'maxInputBytes',
    unit: 'bytes',
    allowed: 100,
    required: all.get(photo)?.length,
  })
  const large = await run(['view', photo], { limits: { maxPixels: 100 } })
  expect(message(large)).toContain('maxPixels (100)')
  all.set('drawn.pdf', pageFile('10 10 m 10 90 90 90 90 10 c h f'))
  const draw = (maxPageSteps: number) =>
    run(['view', 'drawn.pdf', '--page', '1'], { limits: { maxPageSteps } })
  expect(message(await draw(1))).toContain('work limit of 1 drawing steps')
  expect((await draw(2_000_000_000)).exitCode).toBe(0)
  const full = await run(['convert', photo, 'a.png'], { limits: { maxOutputBytes: 100 } })
  expect(message(full)).toContain('larger than 100 bytes')
  const numbers = join(folder, 'numbers.tif')
  const written = await run(['convert', numbers, 'a.npy'], { limits: { maxOutputBytes: 100 } })
  expect(message(written)).toContain('larger than 100 bytes')
  const refused = {
    stage: 'write',
    limit: 'maxOutputBytes',
    unit: 'bytes',
    allowed: 100,
    bytesWritten: 0,
  }
  expect(message(written)).not.toContain('maxWorkingBytes')
  expect(JSON.parse(written.stderr).error.details).toEqual(refused)
  const retry = await run(['convert', photo, 'retry.png'])
  expect(retry.exitCode).toBe(0)
  expect(JSON.parse(full.stderr).error.details).toEqual({
    ...refused,
    required: all.get('retry.png')?.length,
  })
  expect(all.has('a.png') || all.has('a.npy')).toBe(false)
  await expect(run(['--help'], { limits: { maxInputBytes: -1 } })).rejects.toThrow('maxInputBytes')
  await expect(run(['--help'], { limits: { maxOutputBytes: 0 } })).rejects.toThrow('maxOutputBytes')

  for (const [name, data] of inputs) {
    if (!name.startsWith(folder)) continue
    const cut = Buffer.from(data.subarray(0, data.length >> 1))
    const wrong = Buffer.from(data).fill(0xff, data.length >> 2, data.length >> 1)
    for (const stdin of [cut, wrong])
      for (const args of [
        ['inspect', '-'],
        ['view', '-', '--output', 'x.png', '--overwrite'],
      ]) {
        const answer = await run(args, { stdin })
        expect([0, 1, 2]).toContain(answer.exitCode)
        if (answer.exitCode === 1) expect(answer.stderr.trim().split('\n')).toHaveLength(1)
      }
  }

  // The words of the system without its paths.
  const locked: CommandFiles = {
    ...files,
    write: async () => {
      throw Error("EROFS: read-only file system, open '/secret/a.png'")
    },
  }
  const refusal = await runCommand(['view', photo, '--output', 'a.png'], locked)
  expect(message(refusal)).toBe('"a.png" cannot be written: read-only file system.')
})

it('refuses file sink flags before loading a file into a shell', async () => {
  const { run } = shell()
  for (const flag of ['--max-managed-bytes=1', '--explain']) {
    const reply = await run(['convert', 'missing.jpg', 'out.png', flag])
    expect(reply).toMatchObject({ stdout: '', exitCode: 1 })
    expect(message(reply)).toContain('Node command line')
  }
})

it('suggests checking a forced reader before looking for a companion', async () => {
  const { run } = shell([
    ['photo.jpg', await readFile('tests/fixtures/geo/synthetic-rmf-tile.jpg')],
  ])
  const reply = await run(['convert', 'photo.jpg', 'view.png', '--reader=envi'])
  expect(reply).toMatchObject({ stdout: '', exitCode: 1 })
  expect(message(reply)).toContain('inspect without --reader')
  const limit = await run(['convert', 'photo.jpg', 'view.png'], { limits: { maxPixels: 1 } })
  expect(JSON.parse(limit.stderr).error.details).toMatchObject({
    limit: 'maxPixels',
    unit: 'pixels',
    allowed: 1,
    required: 5796,
  })
})

it('keeps the canvas limit in inspection and view errors', async () => {
  const { run } = shell()
  for (const limit of ['maxWorkingBytes', 'maxDecodedBytes']) {
    const limits = { [limit]: 1024, maxPixels: 100000 }
    const file = join(folder, 'photo.png')
    const inspected = await run(['inspect', file], { limits })
    const report = JSON.parse(String(inspected.stdout))
    expect(report.details).toMatchObject({ limit, unit: 'bytes', allowed: 1024 })
    const view = await run(['view', file], { limits })
    expect(JSON.parse(view.stderr).error.details).toEqual(report.details)
    expect(message(view)).toContain(limit)
  }
})

it('stops when it is cancelled, and touches no file after that', async () => {
  const photo = join(folder, 'photo.png')
  const { files } = shell()
  const early = await runCommand(['inspect', photo], files, { signal: AbortSignal.abort() })
  expect(early).toMatchObject({ stdout: '', exitCode: 130 })
  const controller = new AbortController()
  let after = 0
  const count =
    <A extends readonly unknown[], T>(work: (...args: A) => Promise<T>) =>
    async (...args: A) => {
      if (controller.signal.aborted) after++
      return work(...args)
    }
  const watched: CommandFiles = {
    stat: count(files.stat),
    list: count(files.list),
    write: count(files.write),
    async read(path) {
      const data = await files.read(path)
      controller.abort()
      return data
    },
  }
  const { signal } = controller
  const late = await runCommand(['view', photo], watched, { signal })
  expect(late.exitCode).toBe(130)
  expect(after).toBe(0)
})

it('protects the program before reading it or making the picture', async () => {
  const { all, run } = shell()
  const plan = join(folder, 'plan.json')
  const program = new TextEncoder().encode('{"version":1,"steps":[{"statistics":{}}]}')
  all.set(plan, program)
  await writeFile(plan, program)
  for (const invoke of [run, commandLine]) {
    const args = [
      'cite',
      join(folder, 'photo.png'),
      '--component',
      '1',
      '--measure',
      plan,
      '--column',
      'mean',
      '--output',
      `${folder}/./plan.png`,
      '--overwrite',
    ]
    const answer = await invoke(args)
    expect(answer.stderr).toMatch(/plan.json.*--output/)
    expect(answer.exitCode).toBe(1)
    expect(all.has(args[9] ?? '')).toBe(false)
    expect(await readFile(plan, 'utf8')).toBe(new TextDecoder().decode(program))
    expect(all.get(plan)).toBe(program)
  }
})

it('protects the target of an input link and the source of a saved citation', async () => {
  const path = join(folder, 'original.png')
  const alias = join(folder, 'alias.png')
  await writeFile(path, 'invalid')
  await symlink(path, alias)
  for (const args of [
    ['view', alias],
    ['cite', 'absent.json', alias],
    ['cite', alias, '--point', '0,0'],
  ]) {
    const answer = await commandLine([...args, '--output', path, '--overwrite'])
    expect(answer.stderr).toMatch(/original.png.*--output/)
  }
})

it('checks the JSON destination before writing a citation picture', async () => {
  const { all, run } = shell()
  const json = join(folder, 'taken.json')
  const output = join(folder, 'taken.png')
  all.set(json, new Uint8Array(2))
  await writeFile(json, '{}')
  for (const invoke of [run, commandLine]) {
    const answer = await invoke([
      'cite',
      join(folder, 'photo.png'),
      '--point',
      '1,2',
      '--component',
      '1',
      '--output',
      output,
    ])
    expect(answer.stderr).toContain('taken.json')
    expect(all.has(output)).toBe(false)
    expect(await readdir(folder)).not.toContain('taken.png')
  }
})

it('keeps the data file that a header opens as a companion', async () => {
  const header = join(folder, 'band.png.hdr')
  const data = join(folder, 'band.png')
  const description = new TextEncoder().encode(
    'ENVI\nsamples = 2\nlines = 2\nbands = 1\nfile type = ENVI Standard\nheader offset = 0\ndata type = 1\ninterleave = bsq\nbyte order = 0\n',
  )
  const samples = Uint8Array.of(1, 2, 3, 4)
  const { run } = shell([
    [header, description],
    [data, samples],
  ])
  await writeFile(header, description)
  await writeFile(data, samples)
  for (const invoke of [run, commandLine]) {
    const answer = await invoke(['view', header, '--output', data, '--overwrite'])
    expect(answer.stderr).toMatch(/band.png.*--output/)
    expect(await readFile(data)).toEqual(Buffer.from(samples))
  }
})

it('uses the file identity that the shell gives for a second name', async () => {
  const { files } = shell()
  const answer = await runCommand(['view', 'PHOTO.PNG', '--output', 'photo.png', '--overwrite'], {
    ...files,
    stat: async () => ({ id: 'one', bytes: 0, folder: false }),
  })
  expect(answer.stderr).toMatch(/photo.png.*--output/)
})

it('checks replacement through a linked directory before creating the other file', async () => {
  const alias = join(folder, 'linked')
  await symlink(folder, alias)
  await writeFile(join(folder, 'linked.json'), '{}')
  const answer = await commandLine([
    'cite',
    join(folder, 'photo.png'),
    '--point',
    '1,2',
    '--component',
    '1',
    '--output',
    join(alias, 'linked.png'),
    '--overwrite',
  ])
  expect(answer.exitCode).toBe(1)
  expect(await readdir(folder)).not.toContain('linked.png')
})

it('asks the shell to refuse files that arrive between stat and write', async () => {
  const input = join(folder, 'photo.png')
  for (const args of [
    ['view', input, '--output', 'out.png'],
    ['convert', input, 'out.png'],
    ['cite', input, '--region', '0,0,10,10', '--output', 'out.png'],
  ]) {
    const { all, files, run } = shell()
    const path = args[0] === 'cite' ? 'out.json' : 'out.png'
    const late = Uint8Array.of(42)
    files.write = async (name, data, options) => {
      if (name === path) all.set(name, late)
      if (options?.exclusive && all.has(name)) throw Error('EEXIST: already exists')
      all.set(name, data)
    }
    const result = await run(args)
    expect(result.stderr).toContain('already exists')
    expect(all.get(path)).toBe(late)
    if (args[0] === 'view') expect((await run([...args, '--overwrite'])).exitCode).toBe(0)
  }
})

it('saves and checks the spectra of an agent shell without a disk', async () => {
  const { run, all } = shell([
    ['map.wdf', await readFile(join(fixtures, 'scientific-containers/raman.wdf'))],
  ])
  const measure = JSON.parse(await readFile('examples/verified-measurements/raman.json', 'utf8'))
  const made = await run([
    'cite',
    'map.wdf',
    '--measure',
    JSON.stringify({ ...measure, below: 4, take: 1 }),
    '--output',
    'map.png',
  ])
  expect(made.exitCode, made.stderr).toBe(0)
  expect(all.has('map-spectra.csv')).toBe(true)
  expect(all.has('map-place-1-0.png')).toBe(true)
  expect((await run(['cite', 'map-place-1-0.json', 'map.wdf'])).exitCode).toBe(0)
})

it('reads a virtual folder in order and reports the broken file', async () => {
  const page = pageFile(
    'BT /F 10 Tf 10 80 Td (Value) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
  )
  const { run, all } = shell([
    ['reports/z.pdf', page],
    ['reports/a/b.pdf', page],
    ['reports/c.pdf', Buffer.of(0)],
  ])
  const args = ['text', 'reports', '--output', 'words.txt']
  const result = await run(args)
  expect(result.exitCode).toBe(2)
  expect(result.stderr).toContain('reports/c.pdf')
  expect(new TextDecoder().decode(all.get('words.txt'))).toBe(
    '=== reports/a/b.pdf p. 1\nValue\n=== reports/z.pdf p. 1\nValue\n',
  )
  expect((await run(args)).exitCode).toBe(1)
})
