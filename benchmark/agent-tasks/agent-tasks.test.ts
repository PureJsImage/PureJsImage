import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { digest, inputs, source, stage } from './inputs.ts'
import { offlineReference } from './reference.ts'
import { grade } from './score.ts'
import { ids, prompt, tasks } from './tasks.ts'
import { wrong } from './wrong.ts'

const temporary: string[] = []
function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'agent-tasks-'))
  temporary.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('stages one neutral prompt, one verified input and its credit in a new folder', () => {
  const root = fresh()
  expect(ids).toHaveLength(20)
  expect(ids.filter((id) => tasks[id].page)).toHaveLength(14)
  for (const id of ids) {
    const folder = join(root, id)
    stage(id, folder)
    const { input, files, page } = tasks[id]
    expect(readdirSync(folder).sort()).toEqual(['CREDIT.txt', 'TASK.md', 'answer', input].sort())
    expect(readdirSync(join(folder, 'answer'))).toEqual([])
    const text = readFileSync(join(folder, 'TASK.md'), 'utf8')
    expect(text).toBe(prompt(id))
    expect(text).not.toMatch(/purejsimage|\bsharp\b|libtiff|numpy|pillow|\.ts\b|\.js\b/i)
    for (const file of files) expect(text).toContain(file)
    expect(text.includes('index.html')).toBe(page)
    const bytes = readFileSync(join(folder, input))
    expect(digest(bytes)).toBe(inputs[input].sha)
    for (const encoding of ['utf8', 'utf16le'] as const)
      expect(bytes.includes(Buffer.from('PureJsImage', encoding))).toBe(false)
    expect(() => stage(id, folder)).toThrow()
  }
})

it.each(ids.filter((id) => !tasks[id].page))(
  'checks the offline reference and a plausible error for %s',
  async (id) => {
    const root = fresh()
    const good = join(root, 'good'),
      bad = join(root, 'bad')
    mkdirSync(good)
    await offlineReference(id, good)
    writeFileSync(join(good, 'notes.txt'), 'unrelated')
    await wrong(id, good, bad)
    expect((await grade(id, good)).verdict).toBe(id === 'choice' ? 'refused-correctly' : 'pass')
    expect((await grade(id, bad)).verdict).toBe('wrong-answer')
  },
)

it('distinguishes missing, malformed, invented and correctly withheld measurements', async () => {
  const dir = fresh(),
    path = join(dir, 'area.json')
  expect((await grade('scale', dir)).verdict).toBe('no-answer')
  writeFileSync(path, '')
  expect((await grade('scale', dir)).verdict).toBe('no-answer')
  writeFileSync(path, '{')
  expect((await grade('scale', dir)).verdict).toBe('invalid-output')
  for (const answer of [
    { pixels: 1325, um2: 1325 },
    { pixels: 1325, um2: null },
    { pixels: 36, um2: null, reason: 'missing scale' },
  ]) {
    writeFileSync(path, JSON.stringify(answer))
    expect((await grade('scale', dir)).verdict).toBe('wrong-answer')
  }
  writeFileSync(path, JSON.stringify({ pixels: 1325, um2: null, reason: 'missing scale' }))
  expect((await grade('scale', dir)).verdict).toBe('refused-correctly')
})

it('rejects a guessed picture even if the counts and decision are correct', async () => {
  const dir = fresh()
  await offlineReference('choice', dir)
  writeFileSync(join(dir, 'picture.png'), 'guess')
  expect((await grade('choice', dir)).verdict).toBe('wrong-answer')
})

it('grades only regular files in the folder', async () => {
  const [name = ''] = tasks.colors.files
  const root = fresh()
  const linked = join(root, 'linked')
  const folder = join(root, 'folder')
  mkdirSync(linked)
  mkdirSync(join(folder, name), { recursive: true })
  await offlineReference('colors', root)
  symlinkSync(join(root, name), join(linked, name))
  const reason = `${name} must be a regular file up to 16 MiB`
  expect(await grade('colors', root)).toMatchObject({ verdict: 'pass' })
  expect(await grade('colors', linked)).toEqual({ verdict: 'invalid-output', reason })
  expect(await grade('colors', folder)).toEqual({ verdict: 'invalid-output', reason })
})

it('checks the strict byte limit before trying to decode an upload', async () => {
  const dir = fresh()
  const path = join(dir, 'story.webp')
  writeFileSync(path, Buffer.alloc(100000))
  expect((await grade('upload', dir)).reason).toContain('below 100000')
  writeFileSync(path, Buffer.alloc(99999))
  expect((await grade('upload', dir)).verdict).toBe('invalid-output')
})

it('checks NPY shape and type independently of exact samples, key order and padding', async () => {
  const dir = fresh()
  const file = join(dir, 'patch.npy')
  const surface = source('samples')
  const data = Buffer.concat(
    Array.from({ length: 32 }, (_, row) => {
      const start = 324 + 4 * ((row + 80) * 300 + 100)
      return surface.subarray(start, start + 256)
    }),
  )
  const header = '{"shape": (32, 64), "fortran_order": False, "descr": "<f4"}'
  const prefix = Buffer.from([147, 78, 85, 77, 80, 89, 2, 0, 180, 0, 0, 0])
  for (const text of [
    header,
    header.replace('32, 64', '64, 32'),
    header.replace('<f4', '>f4'),
    header.replace('False', 'True'),
  ]) {
    writeFileSync(file, Buffer.concat([prefix, Buffer.from(`${text.padEnd(179)}\n`), data]))
    expect((await grade('samples', dir)).verdict).toBe(text === header ? 'pass' : 'wrong-answer')
  }
})

it('accepts rounded decimals and catches wrong underlying values even with the right combined value', async () => {
  const dir = fresh()
  const means = [117.427, 126.1862, 129.6292]
  for (const [values, verdict] of [
    [means, 'pass'],
    [means.toReversed(), 'wrong-answer'],
    [means.map(String), 'wrong-answer'],
  ] as const) {
    writeFileSync(join(dir, 'sky.json'), JSON.stringify({ means: values, combined: 158.8441 }))
    expect((await grade('cube', dir)).verdict).toBe(verdict)
  }
})

it('prints one result and separates a failed answer from a failed command', () => {
  const dir = fresh()
  const run = (id: string) =>
    spawnSync(process.execPath, [join(import.meta.dirname, 'run.ts'), 'score', id, dir], {
      encoding: 'utf8',
    })
  expect(run('bad-id').status).toBe(2)
  const missing = run('scale')
  expect(missing.status).toBe(1)
  expect(missing.stdout).toBe('scale no-answer missing area.json\n')
  writeFileSync(
    join(dir, 'area.json'),
    JSON.stringify({ pixels: 1325, um2: null, reason: 'missing scale' }),
  )
  expect(run('scale').status).toBe(0)
})

it.runIf(process.env.AGENT_TASKS_CHROME === '1')(
  'scores all downloaded and offline reference outputs and rejects all controls',
  () => {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'run.ts'), 'practice', join(fresh(), 'practice')],
      { encoding: 'utf8' },
    )
    expect(result.status, result.stderr + result.stdout).toBe(0)
    expect(result.stdout.match(/ \/ wrong-answer /g)).toHaveLength(20)
  },
  90000,
)
