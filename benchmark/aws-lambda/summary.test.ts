import { expect, test } from 'vitest'
import { type Row, schema } from '../isolates/result.ts'
import { type Build, builds } from './hosted-plan.ts'
import { summarize } from './summary.ts'

const sha256 = 'a'.repeat(64)
const artifact = { sha256, bytes: 100 }
const configuration = {
  region: 'us-east-1',
  runtime: 'nodejs24.x',
  created: '2026-12-28T20:00:00.000Z',
  trials: 3,
  planned: 9,
  baselineSha256: sha256,
  candidateSha256: sha256,
}

function trial(build: Build, trial: number): Row {
  const base = {
    job: 'page',
    mode: 'lambda',
    trial,
    pass: 'time',
    location: 'deployed',
    input: { ...artifact, id: 'private' },
    bundle: { ...artifact, path: 'private', version: build === 'baseline' ? '1.0.0' : '1.1.0' },
    settings: { calls: 6, limitMB: 256, build, sha256 },
    unavailable: {},
  } as const
  if (build === 'baseline' || trial === 3)
    return {
      ...base,
      status: build === 'baseline' ? 'skipped' : 'timeout',
      expected: false,
      reason: 'private',
      timing: null,
      memory: null,
    }
  return {
    ...base,
    status: 'ok',
    expected: true,
    reason: null,
    api: 'page',
    destination: 'collect',
    versions: { node: 'v24.24.0' },
    check: { kind: 'local', digest: 'private' },
    measurements: { maxMemoryBytes: 300 - trial },
    memory: {
      processPeakRssBytes: 12,
      guestSampleBytes: null,
      hostSampleBytes: null,
      managedRequiredBytes: null,
      cgroupPeakBytes: null,
    },
    timing: {
      loadMs: 90,
      firstMs: trial * 10,
      warmMs: trial === 1 ? [1, 2, 80, 3, 90] : [9, 10, 11, 12, 13],
    },
  }
}

test('summarizes warm medians per trial and keeps failure statuses without private fields', () => {
  const rows = builds.flatMap((build) => [1, 2, 3].map((n) => trial(build, n)))
  const run = { schema, configuration, rows, label: 'private' }
  const cell = { trials: 2, ms: [7, 3, 11, 15], maxMemoryBytes: 299, status: 'timeout' }
  expect(summarize(run, 'abcdef1')).toEqual({
    date: '2026-12-28',
    runtime: 'nodejs24.x',
    node: 'v24.24.0',
    baseline: '1.0.0',
    candidate: '1.1.0',
    commit: 'abcdef1',
    rows: [
      {
        job: 'page',
        architecture: 'x86_64',
        memoryMB: 256,
        baseline: { trials: 0, ms: null, maxMemoryBytes: null, status: 'skipped' },
        candidate: cell,
        bundled: cell,
      },
    ],
  })
  // A trial without a result lowers the count of trials. It adds no failure and no memory reading.
  const open = rows.map(
    (row): Row =>
      row.status === 'timeout'
        ? { ...row, status: 'untested', measurements: { maxMemoryBytes: 999 } }
        : row,
  )
  const { status: _status, ...counted } = cell
  expect(summarize({ ...run, rows: open }, 'abcdef1').rows[0]).toMatchObject({ bundled: counted })
  expect(summarize({ ...run, rows: open }, 'abcdef1').rows[0]?.bundled).not.toHaveProperty('status')
  rows[0] = trial('baseline', 2)
  expect(() => summarize(run, 'abcdef1')).toThrow(/duplicate trial/)
  rows.pop()
  expect(() => summarize(run, 'abcdef1')).toThrow(/complete run/)
})
