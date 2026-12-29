import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { invoke, outcome, trialEnvironment } from './cell.mts'
import { proofs, stressChecks, verify } from './check.mts'
import { earlier } from './extra.mts'
import { scanSource } from './pictures.mts'
import { completion, csv, paired } from './report.mts'
import { type Row, readResult, schema } from './result.ts'

const example = readResult(
  JSON.parse(readFileSync(new URL('./example.json', import.meta.url), 'utf8')),
)
const base = example.rows[0]
if (!base) throw Error('Missing sample')
const row: Row = { ...base, pass: 'time', settings: { calls: 2 } }
const adapter = {
  timing: { loadMs: null, firstMs: 1, warmMs: [2] },
  memory: { processPeakRssBytes: 1234 },
  checks: [proofs.cite.digest, proofs.cite.digest],
  versions: { node: process.version },
}
const response = { status: 0, signal: null, stdout: JSON.stringify(adapter), stderr: '' }
const read = (value: unknown) =>
  outcome(row, 'cite', { ...response, stdout: `progress\n${JSON.stringify(value)}\n` })

test('isolates child runtime settings without changing the parent', () => {
  const parent = {
    NODE_COMPILE_CACHE: 'shared',
    NODE_DISABLE_COMPILE_CACHE: '0',
    NODE_OPTIONS: '--jitless',
    BUN_JSC_useJIT: 'false',
    DENO_DIR: 'shared',
    DENO_V8_FLAGS: '--jitless',
    UV_THREADPOOL_SIZE: '1',
    PATH: 'bin',
    PJI_ISOLATED_VM: 'host',
  }
  expect(trialEnvironment(parent)).toEqual({
    NODE_DISABLE_COMPILE_CACHE: '1',
    PATH: 'bin',
    PJI_ISOLATED_VM: 'host',
  })
  expect(parent.NODE_COMPILE_CACHE).toBe('shared')
})

test('checks every warm result and count before reporting times', () => {
  const ok = read(adapter)
  expect(ok.status).toBe('ok')
  expect(ok.memory?.guestSampleBytes).toBeNull()
  expect(ok.unavailable.guestSampleBytes).toBeTruthy()
  for (const checks of [[proofs.cite.digest], [proofs.cite.digest, 'wrong']]) {
    expect(read({ ...adapter, checks })).toMatchObject({ expected: false, status: 'wrong' })
  }
  expect(read({ ...adapter, timing: { ...adapter.timing, warmMs: [] } }).status).toBe('failed')
  expect(read({ ...adapter, memory: { processPeakRssBytes: 1.25 } }).status).toBe('failed')
})
test('reports signals, timeout, refusal and missing tools separately', () => {
  expect(outcome(row, 'cite', { ...response, signal: 'SIGKILL' })).toMatchObject({
    status: 'killed',
    reason: 'SIGKILL',
    expected: false,
  })
  expect(
    outcome(row, 'cite', {
      ...response,
      error: Object.assign(Error(), { code: 'ETIMEDOUT' }),
      signal: 'SIGKILL',
    }).status,
  ).toBe('timeout')
  expect(read({ error: { code: 'LIMIT_EXCEEDED', message: 'Limit reached' } })).toMatchObject({
    status: 'refused',
    expected: false,
  })
  expect(read({ error: { code: 'UNTESTED', message: 'Unavailable' } })).toMatchObject({
    status: 'untested',
    expected: true,
  })
  expect(
    read({ error: { code: 'UNSUPPORTED_OPERATION', missing: 'TextDecoder', message: 'Missing' } }),
  ).toMatchObject({ status: 'missing-capability', expected: false })
})
test('rejects damaged images and incorrect numbers', () => {
  expect(() => verify('page', { answer: [], pictures: [Uint8Array.of(0)] })).toThrow()
  expect(() =>
    verify('thumbnail', { answer: 'image/jpeg', pictures: [Uint8Array.of(0)] }),
  ).toThrow()
  expect(() =>
    verify('plane', { answer: { width: 2048, height: 2048, sum: 0 }, pictures: [] }),
  ).toThrow()
  expect(verify('empty', { answer: 'ok', pictures: [] }).digest).toBe(proofs.empty.digest)
})
test('keeps missing rows, empty metrics and quoted labels in CSV', () => {
  const text = csv({ schema, label: 'a,"b"', rows: example.rows })
  expect(text.trim().split('\n')).toHaveLength(3)
  expect(text).toContain('"untested"')
  expect(text).toContain('"a,""b"""')
})

test('checks every inspector call without attributing its duration to the job', () => {
  const memory = { ...row, pass: 'memory', settings: { calls: 1 } } as const
  const answer = {
    ...adapter,
    checks: [proofs.cite.digest],
    timing: { loadMs: null, firstMs: null, warmMs: [] },
    memory: { hostSampleBytes: 100, guestSampleBytes: 90 },
  }
  const cell = outcome(memory, 'cite', { ...response, stdout: JSON.stringify(answer) })
  expect(cell.status).toBe('ok')
  expect(cell.memory).toMatchObject({
    hostSampleBytes: 100,
    guestSampleBytes: 90,
    processPeakRssBytes: null,
  })
  expect(
    outcome(memory, 'cite', { ...response, stdout: JSON.stringify({ ...answer, checks: [] }) })
      .status,
  ).toBe('wrong')
})

test('times the input, the job and the answer apart in one more call', () => {
  const assets = mkdtempSync(join(tmpdir(), 'split-'))
  try {
    writeFileSync(join(assets, 'empty.bin'), Uint8Array.of(0))
    writeFileSync(
      join(assets, 'empty.mjs'),
      `export function run() {
        const end = Date.now() + 20
        while (Date.now() < end);
        return { answer: 'ok', pictures: [] }
      }`,
    )
    const cell = invoke({ ...row, job: 'empty', mode: 'bare' }, 'empty', assets)
    expect(cell).toMatchObject({ status: 'ok', timing: { warmMs: [expect.any(Number)] } })
    const { splitInMs = NaN, splitRunMs = NaN, splitOutMs = NaN, splitMs } = cell.measurements ?? {}
    expect(splitInMs).toBeGreaterThan(0)
    expect(splitRunMs).toBeGreaterThan(18)
    expect(splitOutMs).toBeGreaterThan(0)
    expect(splitInMs + splitRunMs + splitOutMs).toBeLessThanOrEqual((splitMs ?? NaN) + 1e-6)
  } finally {
    rmSync(assets, { recursive: true })
  }
})
test('rejects steps above their total and keeps the split call out of the adapter time', () => {
  const measurements = { splitInMs: 1, splitRunMs: 3, splitOutMs: 1, splitMs: 5 }
  const run = (change: object) =>
    outcome(
      row,
      'cite',
      { ...response, stdout: JSON.stringify({ ...adapter, measurements, afterMs: 30, ...change }) },
      100,
    )
  expect(run({})).toMatchObject({ status: 'ok', measurements: { ...measurements, adapterMs: 70 } })
  expect(run({ measurements: { ...measurements, splitRunMs: 4 } }).status).toBe('failed')
  expect(run({ measurements: { splitInMs: 1, splitMs: 5 } }).status).toBe('failed')
  const none = run({ measurements: {}, unavailable: { splitMs: 'No memory at /tmp/x' } })
  expect(none).toMatchObject({ status: 'ok', unavailable: { splitMs: 'No memory at [path]' } })
  expect(none.measurements?.splitMs).toBeUndefined()
})

test('rejects missing APIs now covered by the portable fallback', () => {
  const missing = (name: string) =>
    outcome({ ...row, mode: 'isolated-vm' }, 'cite', {
      ...response,
      stdout: JSON.stringify({
        error: { code: 'UNSUPPORTED_OPERATION', missing: name, message: 'Missing API' },
      }),
    })
  expect(missing('TextDecoder').expected).toBe(false)
  expect(missing('CompressionStream').expected).toBe(false)
})
test('preserves separate cgroup readings and rejects fractional bytes', () => {
  const memory = {
    cgroupPeakBytes: 17,
    cgroupMaxBytes: 100,
    cgroupAnonBytes: 12,
    cgroupFileBytes: 0,
  }
  expect(read({ ...adapter, memory }).memory).toMatchObject(memory)
  expect(read({ ...adapter, memory: { ...memory, cgroupFileBytes: 1.5 } }).status).toBe('failed')
})

test('checks native sample sums and refuses a full-file tiled read', () => {
  const value = [4096, 137226496, 35092]
  const ranges = [
    [0, 4],
    [0, 4096],
    [309906, 5198],
    [351488, 5196],
  ]
  const read = (readBytes: number) =>
    verify('tiled-roi', { answer: { value, readBytes, ranges }, pictures: [] })
  expect(read(14494)).toMatchObject({ readBytes: 14494 })
  expect(() => read(664517)).toThrow('Full read')
  ranges.reverse()
  expect(() => read(14494)).toThrow()
  ranges.reverse()
  value[1] = 0
  expect(() => read(14494)).toThrow()
})
test('requires the sink to finish and check the complete JPEG', () => {
  const drain = (value: unknown) =>
    verify('thumbnail-sink', { answer: { value, readBytes: 1534636 }, pictures: [] })
  expect(drain([84236, 2833750637, true]).bytes).toBe(84236)
  expect(() => drain([84236, 2833750637, false])).toThrow()
  expect(() => drain([83317, 829731178, true])).toThrow()
})

test('requires both instance IDs for a Dynamic Worker stress run', () => {
  const stress = { ...row, job: 'stress', mode: 'agent', settings: { calls: stressChecks.length } }
  const data = {
    ...adapter,
    timing: { ...adapter.timing, warmMs: stressChecks.slice(1).map(() => 1) },
    checks: stressChecks,
  }
  const run = (instances: unknown) =>
    outcome(stress, 'thumbnail', { ...response, stdout: JSON.stringify({ ...data, instances }) })
  expect(run({ hostInstance: 'h' }).status).toBe('failed')
  const ids = { hostInstance: 'h', guestInstance: 'g' }
  expect(run(ids)).toMatchObject({ status: 'ok', settings: ids })
})

test('pairs alternating trials and marks changes that cross zero', () => {
  const rows: Row[] = []
  for (let trial = 1; trial <= 6; trial++) {
    for (const build of trial % 2 ? ['baseline', 'candidate'] : ['candidate', 'baseline']) {
      const before = build === 'baseline'
      rows.push({
        ...row,
        trial,
        settings: { build, calls: 3 },
        timing: {
          loadMs: null,
          firstMs: before ? 10 : trial + 7,
          warmMs: before ? [2, 4] : [1, 2],
        },
      })
    }
  }
  const last = rows.at(-1)
  if (!last) throw Error('No trial')
  last.status = 'failed'
  const [first, warm] = paired(rows)
  expect(paired(rows).some((r) => r.metric === 'CPU ms per pass')).toBe(false)
  for (const item of rows)
    item.measurements = { cpuMs: item.settings?.build === 'baseline' ? 12 : 11 }
  expect(paired(rows).find((r) => r.metric === 'CPU ms per pass')).toMatchObject({
    pairs: 5,
    delta: '-1.0 [-1.0,-1.0]',
  })
  expect(first).toMatchObject({ pairs: 5, omitted: 1, mark: '~', delta: '0.0 [-2.0,2.0]' })
  expect(warm).toMatchObject({
    metric: 'warm ms',
    before: '3.0 [3.0,3.0]',
    after: '1.5 [1.5,1.5]',
    mark: '',
  })
  expect(paired(rows.slice(0, 9))[0]).toMatchObject({ pairs: 4, omitted: 1, mark: '<5' })
  expect(
    paired([
      { ...last, status: 'ok', settings: { build: 'candidate', calls: 2 } },
      { ...last, status: 'ok' },
    ]),
  ).toEqual([])
})

test('accepts the older thumbnail only from the older build and marks the change', () => {
  const { digest } = proofs.thumbnail
  const run = (build: string, check?: string) =>
    outcome({ ...row, trial: 1, settings: { build, calls: 2 } }, 'thumbnail', {
      ...response,
      stdout: JSON.stringify({ ...adapter, checks: [check, check] }),
    })
  const before = run('baseline', earlier.thumbnail)
  const after = run('candidate', digest)
  expect(before).toMatchObject({ status: 'ok', check: { digest: earlier.thumbnail } })
  expect(run('baseline', digest)).toMatchObject({ status: 'ok', check: { digest } })
  expect(run('candidate', earlier.thumbnail).status).toBe('wrong')
  expect(paired([before, after])[0]).toMatchObject({ pairs: 1, output: 'changed' })
  expect(paired([run('baseline', digest), after])[0]).toMatchObject({ output: 'same' })
})

test('rejects a substitute scan before decoding it', () => {
  expect(() => scanSource(import.meta.filename)).toThrow('Wrong Haeckel scan')
})

test('keeps forced GC samples separate from the reservation and timing', () => {
  const measured: Row = {
    ...row,
    mode: 'node',
    pass: 'memory',
    settings: { calls: 1, forcedGC: true },
  }
  const run = (managedSampleBytes: number) =>
    outcome(measured, 'cite', {
      ...response,
      stdout: JSON.stringify({
        ...adapter,
        checks: [proofs.cite.digest],
        timing: { loadMs: null, firstMs: null, warmMs: [] },
        memory: { managedRequiredBytes: 100 },
        measurements: { managedSampleBytes, forcedCollections: 3 },
      }),
    })
  expect(run(0).status).toBe('failed')
  expect(run(80)).toMatchObject({
    status: 'ok',
    settings: { maxManagedBytes: 100 },
    measurements: { managedSampleBytes: 80 },
    timing: { firstMs: null },
  })
})

test('keeps completed rows and rejects incomplete rounds and unexpected statuses', () => {
  const ok = read(adapter)
  expect(ok.unavailable.cpuMs).toBeTruthy()
  expect(ok.measurements?.callsPerSecond).toBeCloseTo(2000 / 3)
  const result = { schema, configuration: { planned: 2 }, rows: [ok] } as const
  expect(completion({ ...result, rows: [ok] })).toMatchObject({ incomplete: true, failed: true })
  for (const [code, status, expected] of [
    ['SKIPPED', 'skipped', true],
    ['UNTESTED', 'untested', true],
    ['WRONG', 'wrong', false],
    ['REFUSED', 'refused', false],
    ['FAILED', 'failed', false],
    ['MISSING_CAPABILITY', 'missing-capability', false],
    ['KILLED', 'killed', false],
    ['TIMEOUT', 'timeout', false],
  ] as const) {
    const item = read({ error: { code, message: 'Example' } })
    expect(item).toMatchObject({ status, expected })
    expect(completion({ ...result, rows: [ok, item] })).toMatchObject({
      incomplete: false,
      failed: !expected,
    })
  }
})
