import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openCitation } from '../src/cite/node.ts'
import { collectCommand } from '../src/collect/command.ts'
import { commonFolder } from '../src/collect/disk.ts'
import { checkFolder, collectFolder, csvOf, type Job } from '../src/collect/node.ts'
import { drawn, sheet } from './helpers/cite.ts'

const page = (power: string, model: string) => {
  const table = drawn([72, 222, 322, 422], 700, [
    ['Quantity', 'Limit (W)', 'Measured (W)'],
    ['Output power', '45.0', power],
    ['Model', '', model],
  ])
  return sheet(table.words, table.lines)
}
const job: Job = {
  values: {
    power: { row: 'Output power', heading: 'Measured', unit: 'W', max: 'limit' },
    limit: { row: 'Output power', heading: 'Limit', unit: 'W' },
    model: { row: 'Model', heading: 'Measured' },
  },
}
const evil = `<img src=x onerror=alert(1)> & 'b'.pdf`

let root = ''
let input = ''
const out = (name: string) => join(root, name)
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'collect-'))
  input = out('reports')
  await mkdir(join(input, 'lab b'), { recursive: true })
  await writeFile(join(input, 'one.pdf'), page('41.5', '=1+"x"'))
  await writeFile(join(input, 'lab b', evil), page('46.1', 'PX <b>7</b>'))
  await writeFile(join(input, 'notes.txt'), 'no picture')
  await writeFile(join(input, '.hidden'), 'x')
  await symlink('/etc/passwd', join(input, 'link.pdf'))
})
afterAll(() => rm(root, { recursive: true, force: true }))

/** Every file of a result with its bytes. */
async function all(folder: string) {
  const files = new Map<string, string>()
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name)
      files.set(path.slice(folder.length + 1), (await readFile(path)).toString('latin1'))
    }
  return new Map([...files].sort())
}

describe('a folder of files', () => {
  it('writes a table, a report and one citation with a picture for each value', async () => {
    const result = await collectFolder(input, out('first'), job)
    expect(result).toMatchObject({
      files: 4,
      kept: 0,
      found: { yes: 6, look: 0, unclear: 0, no: 0, failed: 2 },
      outside: 1,
    })
    const files = await all(out('first'))
    const table = files.get('table.csv') ?? ''
    expect(table.split('\r\n').map((line) => line.split(',').slice(0, 9).join())).toEqual([
      'file,name,item,state,value,unit,min,max,within',
      `lab b/${evil},power,,yes,46.1,W,,45,no`,
      `lab b/${evil},limit,,yes,45,W,,,`,
      `lab b/${evil},model,,yes,PX <b>7</b>,,,,`,
      'link.pdf,,,failed,,,,,',
      'notes.txt,,,failed,,,,,',
      'one.pdf,power,,yes,41.5,W,,45,yes',
      'one.pdf,limit,,yes,45,W,,,',
      // A spreadsheet must not run this.
      `one.pdf,model,,yes,"'=1+""x""",,,,`,
      '',
    ])
    const report = files.get('report.html') ?? ''
    expect(report).not.toMatch(/<img src=x|<b>|<script/iu)
    expect(report).toContain("default-src 'none'")
    expect(report.indexOf('46.1 W')).toBeLessThan(report.indexOf('Everything else'))
    expect(report.indexOf('41.5 W')).toBeGreaterThan(report.indexOf('Everything else'))
    const citation = files.get('citations/one.pdf/power.json') ?? ''
    expect(files.has('pictures/one.pdf/power.png')).toBe(true)
    await expect(openCitation(citation, { file: join(input, 'one.pdf') })).resolves.toMatchObject({
      same: 'yes',
    })
    // Nothing says where this computer keeps the files.
    for (const text of files.values()) expect(text).not.toContain(root)
  })

  it('goes on after a stop, and the result is the same', async () => {
    const stop = new AbortController()
    const stopped = collectFolder(input, out('second'), job, {
      signal: stop.signal,
      onProgress: ({ completed }) => completed === 2 && stop.abort('power cut'),
    })
    await expect(stopped).rejects.toBe('power cut')
    // A file that was not finished leaves other files behind.
    await mkdir(join(out('second'), 'pictures', 'one.pdf'), { recursive: true })
    await writeFile(join(out('second'), 'pictures', 'one.pdf', 'old.png.part'), 'half')
    expect(await collectFolder(input, out('second'), job)).toMatchObject({ kept: 1 })
    expect(await all(out('second'))).toEqual(await all(out('first')))
  })

  it('checks only the named files of a folder with too many others', async () => {
    const project = out('project')
    const pdf = await readFile(join(input, 'one.pdf'))
    for (const name of ['modules', 'a', 'b']) await mkdir(join(project, name), { recursive: true })
    const names = ['.report.pdf', 'one.pdf', 'a/two.pdf', 'b/three.pdf']
    for (const name of names) await writeFile(join(project, name), pdf)
    await symlink('two.pdf', join(project, 'a', 'link.pdf'))
    for (let i = 0; i <= 8192; i += 512)
      await Promise.all(
        Array.from({ length: 512 }, (_, j) => writeFile(join(project, 'modules', `${i + j}`), '')),
      )
    const inputs = ['.report.pdf', 'one.pdf', 'a', 'b'].map((name) => join(project, name))
    await collectFolder(inputs, out('named'), job)
    const right = { open: [], gone: [], changed: [], added: [], table: true }
    expect(await checkFolder(out('named'))).toEqual({
      ...right,
      same: { yes: 12, unclear: 0, no: 0 },
    })

    await rm(join(project, '.report.pdf'))
    await writeFile(join(project, 'one.pdf'), page('40.0', 'other'))
    await rm(join(project, 'a', 'link.pdf'))
    await writeFile(join(project, 'a', 'link.pdf'), pdf)
    expect(await checkFolder(out('named'))).toMatchObject({
      gone: ['.report.pdf'],
      changed: ['a/link.pdf', 'one.pdf'],
      added: [],
    })
    await rm(project, { recursive: true })
  })

  it('reads again what changed, and drops what is gone', async () => {
    const folder = out('third')
    await collectFolder(input, folder, job)
    await rename(join(input, 'one.pdf'), join(input, 'two.pdf'))
    expect(await collectFolder(input, folder, job)).toMatchObject({ kept: 1, removed: 1 })
    expect([...(await all(folder)).keys()].filter((name) => name.includes('one.pdf'))).toEqual([])
    const again = await collectFolder(input, folder, { values: { limit: job.values.limit ?? {} } })
    expect(again).toMatchObject({ kept: 0, again: expect.stringMatching(/job is another one/u) })
    expect([...(await all(folder)).keys()].filter((name) => name.includes('power'))).toEqual([])
    await rename(join(input, 'two.pdf'), join(input, 'one.pdf'))
  })

  it('checks a result of another version, and reads the files again only in a new run', async () => {
    const folder = out('older')
    vi.resetModules()
    vi.doMock(import('../src/cite/page.ts'), async (original) => ({
      ...(await original()),
      madeBy: 'purejsimage 0.0.1',
    }))
    try {
      const older = await import('../src/collect/node.ts')
      await older.collectFolder(input, folder, job)
    } finally {
      vi.doUnmock('../src/cite/page.ts')
      vi.resetModules()
    }
    expect(JSON.parse(await readFile(join(folder, 'job.json'), 'utf8')).madeBy).toBe(
      'purejsimage 0.0.1',
    )
    expect(await checkFolder(folder)).toMatchObject({
      same: { yes: 6, unclear: 0, no: 0 },
      changed: [],
      gone: [],
      table: true,
    })
    expect(await collectFolder(input, folder, job)).toMatchObject({
      kept: 0,
      again: 'The last run was made by purejsimage 0.0.1, so all files were read again.',
    })
  })

  it.each([
    ['a missing picture', 'pictures/one.pdf/power.png', undefined],
    ['a changed picture', 'pictures/one.pdf/power.png', 'other'],
    ['a missing citation', 'citations/one.pdf/limit.json', undefined],
  ])('writes the files of a report with %s again', async (_, name, data) => {
    const folder = out('repaired')
    await collectFolder(input, folder, job)
    const whole = await all(folder)
    const path = join(folder, name)
    expect(whole.has(name)).toBe(true)
    if (data === undefined) await rm(path)
    else await writeFile(path, data)
    expect(await collectFolder(input, folder, job)).toMatchObject({
      kept: 1,
      again: 'The citations or pictures of 1 file were missing or changed, so it was read again.',
    })
    expect(await all(folder)).toEqual(whole)
    const last = await collectFolder(input, folder, job)
    expect(last.kept).toBe(2)
    expect(last).not.toHaveProperty('again')
  })

  it('keeps a finished file when the next run stops while it looks at it', async () => {
    const folder = out('stopped')
    await collectFolder(input, folder, job)
    const whole = await all(folder)
    const stop = new AbortController()
    const stopped = collectFolder(input, folder, job, {
      signal: stop.signal,
      onProgress: ({ completed }) => {
        if (completed === 2) setImmediate(() => stop.abort('power cut'))
      },
    })
    await expect(stopped).rejects.toBe('power cut')
    const names = [...(await all(folder)).keys()].filter((name) => name.startsWith('done/'))
    expect(names).toEqual([...whole.keys()].filter((name) => name.startsWith('done/')))
  })

  it('finds the folder of all inputs, and none for two drives', () => {
    expect(commonFolder(['/a/b/c', '/a/bc'], posix)).toBe('/a')
    expect(commonFolder(['/a', '/b'], posix)).toBe('/')
    expect(commonFolder(['C:\\lab\\a', 'C:\\lab\\b\\c'], win32)).toBe('C:\\lab')
    expect(commonFolder(['C:\\', 'C:\\lab'], win32)).toBe('C:\\')
    expect(() => commonFolder(['C:\\reports', 'D:\\archive'], win32)).toThrow(
      '"C:\\reports" and "D:\\archive" are on different drives. Read each drive on its own.',
    )
  })

  it('checks all citations again, and lists only what is not the same', async () => {
    const folder = out('first')
    expect(await checkFolder(folder)).toEqual({
      same: { yes: 6, unclear: 0, no: 0 },
      open: [],
      gone: [],
      changed: [],
      added: [],
      table: true,
    })
    const file = await readFile(join(input, 'one.pdf'))
    await writeFile(join(input, 'one.pdf'), page('31.5', 'PX-9'))
    await writeFile(join(input, 'new.pdf'), file)
    await rename(join(input, 'notes.txt'), join(input, '.notes'))
    const place = join(folder, 'citations', 'lab b', evil, 'power.json')
    const citation = await readFile(place, 'utf8')
    await writeFile(place, citation.replace('46.1', '40.1'))
    await writeFile(join(folder, 'table.csv'), 'other')
    const checked = await checkFolder(folder)
    expect(checked).toMatchObject({
      same: { yes: 2, unclear: 0, no: 4 },
      gone: ['notes.txt'],
      changed: ['one.pdf'],
      added: ['new.pdf'],
      table: false,
    })
    expect(checked.open.map(({ file }) => file)).toEqual([
      `lab b/${evil}`,
      'one.pdf',
      'one.pdf',
      'one.pdf',
    ])
    await rm(join(input, 'one.pdf'))
    expect((await checkFolder(folder)).gone).toEqual(['notes.txt', 'one.pdf'])
  })

  it('keeps away from folders of other people and from links', async () => {
    const mine = out('mine')
    await mkdir(mine)
    await writeFile(join(mine, 'thesis.txt'), 'x')
    await expect(collectFolder(input, mine, job)).rejects.toThrow(/holds other files/u)
    const folder = out('second')
    await rm(join(folder, 'citations'), { recursive: true })
    await symlink(mine, join(folder, 'citations'))
    await expect(collectFolder(input, folder, job)).rejects.toThrow(/is a link/u)
    expect(await readdir(mine)).toEqual(['thesis.txt'])
  })
})

describe('the command', () => {
  const host = {
    program: 'npx purejsimage',
    fonts: async () => ({}),
    limits: async () => undefined,
  }
  const run = (...args: string[]) => collectCommand(host, args, new AbortController().signal)

  it('reads a job from a file or a text, and says what needs a person', async () => {
    const file = out('job.json')
    await writeFile(out('mean.json'), JSON.stringify({ version: 1, steps: [] }))
    await writeFile(
      file,
      JSON.stringify({ values: { ...job.values, program: { measure: 'mean.json' } } }),
    )
    const answer = await run(join(input, 'new.pdf'), '--job', file, '--output', out('command'))
    expect(answer).toMatchObject({
      files: 1,
      found: { yes: 3, failed: 1 },
      report: `${out('command')}/report.html`,
      next: expect.stringMatching(/^1 line needs a person/u),
      exitCode: 2,
    })
    expect(JSON.stringify(answer)).not.toContain('"folder"')
    await expect(run(out('command'), '--check')).resolves.toMatchObject({
      same: { yes: 3 },
      added: [],
    })
    await expect(
      run(input, '--job', '{"values":{"a":{"row"}}}', '--output', out('x')),
    ).rejects.toThrow(/no JSON/u)
    await expect(run(input, '--output', out('x'))).rejects.toThrow(/Give --job/u)
    await expect(run(out('command'), '--check', '--job', file)).rejects.toThrow(/Leave out --job/u)
  })
})

describe('the table', () => {
  it('keeps negative numbers and stops formulas', () => {
    const line = { file: '-2+3|cmd', name: 'a', state: 'yes', notes: [] } as const
    const cells = (value: string | number) =>
      csvOf([{ ...line, value }])
        .split('\r\n')[1]
        ?.split(',')
    expect(cells(-5.2)?.[4]).toBe('-5.2')
    expect(cells('-5.2 dBm')?.[4]).toBe('-5.2 dBm')
    expect(cells('@SUM(A1)')?.[4]).toBe("'@SUM(A1)")
    expect(cells(1)?.[0]).toBe("'-2+3|cmd")
  })
})

describe('the evidence of each line', () => {
  const small = {
    values: {
      a: { row: 'Output power', heading: 'Measured' },
      b: { row: 'Output power', heading: 'Limit' },
    },
  }
  const saved = 'saved'
  beforeAll(async () => {
    const source = out('samples')
    await mkdir(source)
    await writeFile(join(source, 'a.pdf'), page('41.5', 'PX-7'))
    await writeFile(join(source, 'broken.pdf'), '%PDF-1.7\n')
    await symlink('a.pdf', join(source, 'link.pdf'))
    await collectFolder(source, out(saved), small)
    expect(await checkFolder(out(saved))).toMatchObject({
      same: { yes: 2 },
      table: true,
      changed: [],
    })
  })
  it.each([
    ['another citation', 'citations', 'json'],
    ['another picture', 'pictures', 'png'],
    ['an empty citation', 'citations', 'json'],
  ])('reports %s even though the source is unchanged', async (change, kind, extension) => {
    const path = join(out(saved), kind, 'a.pdf')
    const file = join(path, `a.${extension}`)
    const original = await readFile(file)
    try {
      await writeFile(
        file,
        change.startsWith('an empty') ? '[]' : await readFile(join(path, `b.${extension}`)),
      )
      expect(await checkFolder(out(saved))).toMatchObject({
        same: { yes: 1, no: 1 },
        open: [{ citation: 'citations/a.pdf/a.json', same: 'no' }],
      })
    } finally {
      await writeFile(file, original)
    }
  })
  it.each(['broken.pdf', 'link.pdf'])('reports a regular file in place of %s', async (name) => {
    const file = join(out('samples'), name)
    await rename(file, out(name))
    try {
      await writeFile(file, page('41', 'new'))
      expect((await checkFolder(out(saved))).changed).toEqual([name])
    } finally {
      await rename(out(name), file)
    }
  })
  it('keeps an interrupted first write apart from a foreign partial file', async () => {
    const foreign = out('foreign')
    await mkdir(foreign)
    await writeFile(join(foreign, 'job.json.part'), '{')
    const source = join(out('samples'), 'a.pdf')
    await expect(collectFolder(source, foreign, small)).rejects.toThrow(/holds other files/u)
    expect(await readFile(join(foreign, 'job.json.part'), 'utf8')).toBe('{')
    await mkdir(out('retry'))
    const part = join(out('retry'), '.purejsimage-0f8fad5b-d9cb-469f-a165-70867728950e.part')
    await writeFile(part, '{')
    expect((await collectFolder(source, out('retry'), small)).found.yes).toBe(2)
    expect(await readFile(part, 'utf8')).toBe('{')
  })
  it.skipIf(process.platform === 'win32')(
    'keeps two unusable names and a real file with the placeholder name apart',
    async () => {
      const dir = out('odd')
      await mkdir(dir)
      for (const name of ['one:1', 'two:2', '[invalid name 1]'])
        await writeFile(join(dir, name), '')
      const result = out('odd-result')
      expect((await collectFolder(dir, result, small)).files).toBe(3)
      expect(await readdir(join(result, 'done'))).toHaveLength(3)
      expect(await checkFolder(result)).toMatchObject({
        table: true,
        changed: [],
        added: [],
        gone: [],
      })
    },
  )
})

it('reads an unchanged header again when its data changes', async () => {
  const header = out('map.hdr')
  const data = out('map.img')
  await writeFile(
    header,
    `ENVI
samples = 2
lines = 2
bands = 1
file type = ENVI Standard
data type = 1
interleave = bip
byte order = 0
`,
  )
  const folder = out('map-result')
  const run = () => collectFolder(header, folder, { values: { sample: { point: { x: 0, y: 0 } } } })
  await writeFile(data, Uint8Array.of(2, 3, 4, 5))
  await run()
  expect((await run()).kept).toBe(1)
  await writeFile(data, Uint8Array.of(6, 3, 4, 5))
  expect((await checkFolder(folder)).changed).toEqual(['map.hdr'])
  expect((await run()).kept).toBe(0)
  expect(await readFile(join(folder, 'table.csv'), 'utf8')).toContain(',6,')
})
