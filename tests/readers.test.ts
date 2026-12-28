import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  isBad,
  newsOf,
  outside,
  type Reason,
  type Reasons,
  type Result,
  reasonFor,
  render,
  stableFormats,
} from '../benchmark/readers/compare.ts'
import {
  type Difference,
  fits,
  tally,
  unitName,
  upright,
  withoutColors,
} from '../benchmark/readers/ours.ts'

const different = (...differences: Difference[]): Result => ({
  status: 'different',
  format: 'bmp',
  source: 'test',
  differences,
  max: Math.max(...differences.map(({ max = 0 }) => max)),
})
const equal: Result = { status: 'equal', format: 'bmp', source: 'test' }
const rounding: Reason = {
  files: '\\.bmp$',
  what: ['values'],
  max: 1,
  why: 'Rounding',
  right: 'ours',
  evidence: 'Calculated by hand',
}

it('uses a known reason only for the difference that it describes', () => {
  const small = different({ what: 'values', max: 1 })
  expect(reasonFor('a/b.bmp', small, [rounding])).toBe(rounding)
  expect(reasonFor('a/b.png', small, [rounding])).toBeUndefined()
  expect(reasonFor('a/b.bmp', different({ what: 'values', max: 2 }), [rounding])).toBeUndefined()
  // A second kind of difference needs a reason of its own.
  const two = different({ what: 'values', max: 1 }, { what: 'size' })
  expect(reasonFor('a/b.bmp', two, [rounding])).toBeUndefined()
})

it('reports a difference once, and a known reason never as bad news', () => {
  const large = different({ what: 'values', max: 9 })
  const entry = { hash: '', size: 0, time: 0 }
  const files = {
    'worse.bmp': { ...entry, result: large, was: equal },
    'as-before.bmp': { ...entry, result: large, was: large },
    'explained.bmp': { ...entry, result: different({ what: 'values', max: 1 }), was: equal },
    'better.bmp': { ...entry, result: equal, was: large },
    'not-run.bmp': { ...entry, result: large },
  }
  const news = newsOf({ files }, [rounding])
  expect(news.map(({ path, before, now }) => [path, before, now])).toEqual([
    ['worse.bmp', 'equal', 'different'],
    ['explained.bmp', 'equal', 'different, known reason'],
    ['better.bmp', 'different', 'equal'],
  ])
  expect(news.filter(isBad).map(({ path }) => path)).toEqual(['worse.bmp'])
  const report = render({ files }, [rounding], news, '')
  expect(report).toContain('### equal → different (1)')
  expect(report).toContain('| 1 | Rounding | ours |')
})

it('lists the refused files that have no reason', () => {
  const entry = { hash: '', size: 0, time: 0 }
  const refused: Result = { status: 'refused by us', format: 'bmp', source: 'test', message: 'No' }
  const files = { 'a.bmp': { ...entry, result: refused }, 'b.bmp': { ...entry, result: refused } }
  const broken: Reason = {
    ...rounding,
    files: '^a',
    what: [],
    status: 'refused by us',
    why: 'Broken',
  }
  const report = render({ files }, [broken], [], '')
  expect(report).toContain('## Refused by us without a reason (1)\n\n- `b.bmp`')
  expect(report).toContain('| 1 | Broken | ours |')
})

it('allows a lossy photo what two other decoders differ by', () => {
  const values = (max: number, mean: number): Difference => ({ what: 'values', max, mean })
  const answer = (...differences: Difference[]) => ({
    differences,
    samples: 1,
    max: 0,
    mean: 0,
    notes: [],
  })
  const limit = { max: 3, mean: 0.2, from: '' }
  expect(outside(answer(values(3, 0.1)), limit)).toEqual([])
  expect(outside(answer(values(4, 0.1)), limit)).toHaveLength(1)
  expect(outside(answer(values(3, 0.3)), limit)).toHaveLength(1)
  expect(outside(answer(values(1, 0.1)), undefined)).toHaveLength(1)
  expect(outside(answer({ what: 'size' }), limit)).toHaveLength(1)
})

it('counts samples that differ, also beside numbers that are not numbers', () => {
  const into = tally(Float64Array.of(1, NaN, NaN, 4), Float64Array.of(1, NaN, 3, 6))
  expect(into).toEqual({ count: 2, of: 4, sum: 2, max: Infinity, first: 2 })
  expect(tally(BigInt64Array.of(5n), Float64Array.of(5)).count).toBe(0)
})

it('brings both sides to the same axes, units and direction', () => {
  const axis = (id: string, length: number) => ({ id, length })
  // Equal lengths go together by name.
  const [first] = fits(
    ['row', 'z', 'y', 'x'],
    [1, 4, 4, 5],
    [axis('x', 5), axis('y', 4), axis('z', 4)],
  )
  expect(first?.map((dimension) => dimension?.id)).toEqual([undefined, 'z', 'y', 'x'])
  expect(fits(['y', 'x'], [4, 6], [axis('x', 5), axis('y', 4)])).toEqual([])
  expect(['um', 'Counts/s', '1/um', 'none'].map(unitName)).toEqual(['µm', 'counts/s', '1/µm', ''])
  // EXIF 6: the first column of the stored picture is the top row, from right to left.
  expect([...upright(Uint8Array.of(1, 2, 3, 4, 5, 6), 3, 2, 1, 6)]).toEqual([4, 1, 5, 2, 6, 3])
})

it('takes the color chunks out of a PNG and keeps the others', () => {
  const chunk = (name: string, size: number) =>
    Buffer.concat([Buffer.from([0, 0, 0, size]), Buffer.from(name), Buffer.alloc(size + 4)])
  const head = Buffer.alloc(8)
  const png = Buffer.concat([head, chunk('IHDR', 13), chunk('gAMA', 4), chunk('IDAT', 3)])
  expect(Buffer.from(withoutColors(png))).toEqual(
    Buffer.concat([head, chunk('IHDR', 13), chunk('IDAT', 3)]),
  )
})

it('has evidence for each known reason', () => {
  const { limits, reasons }: Reasons = JSON.parse(
    readFileSync('benchmark/readers/reasons.json', 'utf8'),
  )
  for (const { max, mean, from } of Object.values(limits)) {
    expect(max).toBeGreaterThan(mean)
    expect(from.length).toBeGreaterThan(20)
  }
  for (const { files, says = '', why, right, evidence } of reasons) {
    expect(() => new RegExp(`${files}${says}`)).not.toThrow()
    expect(['ours', 'the other', 'both', 'neither']).toContain(right)
    expect(Math.min(why.length, evidence.length)).toBeGreaterThan(10)
  }
  expect(stableFormats().length).toBeGreaterThan(100)
})

/** Reads PGM. For wrong.pgm it changes one sample. */
const otherReader = `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
if (process.argv.includes('--versions')) console.log('{"test reader":"1"}')
else for await (const line of createInterface({ input: process.stdin })) {
  const { path, dump } = JSON.parse(line)
  const file = readFileSync(path)
  const [width, height] = file.toString('latin1').split('\\n')[1].split(' ').map(Number)
  const data = file.subarray(-width * height)
  if (path.endsWith('wrong.pgm')) data[4] += 7
  writeFileSync(dump, data)
  const part = { at: {}, x: 0, y: 0, width, height, offset: 0 }
  const image = { name: null, dims: ['y', 'x'], shape: [height, width], type: 'uint8', parts: [part], frame: 0 }
  console.log(JSON.stringify({ format: 'netpbm', reader: 'test reader', images: [image] }))
}
`

it('compares files, finds the wrong one and has nothing new the second time', () => {
  const folder = mkdtempSync(join(tmpdir(), 'readers-test-'))
  onTestFinished(() => rmSync(folder, { recursive: true }))
  const write = (name: string, data: string | Uint8Array, mode = 0o644) => {
    const path = join(folder, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data, { mode })
    return path
  }
  // The sources stand in for a built package.
  write('package/package.json', '{"type":"module","version":"0.0.0"}')
  for (const name of [
    'index',
    'codec-entries/all',
    'codec-entries/experimental/heic',
    'inspect/node',
    'scientific/node',
  ])
    write(`package/dist/${name}.js`, `export * from ${JSON.stringify(resolve(`src/${name}.ts`))}`)
  const picture = Buffer.concat([Buffer.from('P5\n3 2\n255\n'), Buffer.from([1, 2, 3, 4, 5, 6])])
  for (const name of ['right', 'wrong']) write(`files/${name}.pgm`, picture)
  const python = write('other.mjs', otherReader, 0o755)
  const state = join(folder, 'state.json')
  const run = () => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        'benchmark/readers/compare.ts',
        join(folder, 'files'),
        ...['--state', state, '--report', join(folder, 'report.md'), '--python', python],
        ...['--package', join(folder, 'package'), '--jobs', '2'],
      ],
      { encoding: 'utf8', env: { ...process.env, TMPDIR: folder } },
    )
    expect(stderr).toBe('')
    return { status, stdout, report: readFileSync(join(folder, 'report.md'), 'utf8') }
  }
  const first = run()
  expect(first.status).toBe(1)
  expect(first.report).toContain(
    '`files/wrong.pgm` test reader: values, 1 of 6, up to 7.000, ours 5, other 12',
  )
  expect(first.report).toMatch(/\| netpbm \| 1 \| {2}\| 1 \|/)
  const second = run()
  expect(second).toMatchObject({
    status: 0,
    stdout: expect.stringMatching(/^Nothing new\. 0 files/),
  })
  expect(second.report).toContain('Nothing new.')
})
