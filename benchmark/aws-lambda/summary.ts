import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { type Row, readResult } from '../isolates/result.ts'
import { isJob } from './hosted-jobs.ts'
import { type Build, sizes } from './hosted-plan.ts'

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const left = sorted[Math.floor((sorted.length - 1) / 2)]
  const right = sorted[Math.floor(sorted.length / 2)]
  assert(left !== undefined && right !== undefined)
  return (left + right) / 2
}

function cell(rows: Row[], trials: number) {
  assert(
    rows.length === trials && new Set(rows.map((row) => row.trial)).size === trials,
    'Missing or duplicate trial.',
  )
  const warm = []
  const first = []
  const errors = new Set<string>()
  let maxMemoryBytes: number | null = null
  for (const row of rows) {
    // The readings of such a trial can belong to an environment with older settings.
    if (row.status === 'untested') continue
    const peak = row.measurements?.maxMemoryBytes
    if (peak !== undefined) maxMemoryBytes = Math.max(maxMemoryBytes ?? 0, peak)
    if (row.status !== 'ok') {
      errors.add(row.status)
      continue
    }
    const time = row.timing
    assert(
      time && time.firstMs !== null && time.warmMs.length === 5 && peak,
      'Incomplete readings.',
    )
    warm.push(median(time.warmMs))
    first.push(time.firstMs)
  }
  // Keep the four times together to fit the public file. Round only after taking medians.
  const ms = warm.length
    ? [median(warm), Math.min(...warm), Math.max(...warm), median(first)].map((n) =>
        Number(n.toFixed(3)),
      )
    : null
  const status = [...errors].sort().join(', ') || (warm.length ? '' : 'untested')
  return { trials: warm.length, ms, maxMemoryBytes, ...(status && { status }) }
}

export function summarize(value: unknown, commit: string) {
  assert(/^[a-f0-9]{7,40}$/.test(commit), 'Supply the measured commit.')
  const { configuration, rows } = readResult(value)
  assert(
    configuration && rows.length && configuration.planned === rows.length,
    'Expected a complete run.',
  )
  const { created, region, runtime, trials } = configuration
  assert(region === 'us-east-1' && runtime === 'nodejs24.x', 'Unexpected Lambda configuration.')
  assert(typeof created === 'string' && new Date(created).toISOString() === created)
  assert(typeof trials === 'number' && Number.isSafeInteger(trials) && trials > 0)
  const versions = new Map<string, string>()
  const jobs = new Set<string>()
  let node: string | undefined
  for (const row of rows) {
    assert(isJob(row.job) && row.location === 'deployed' && row.pass === 'time')
    assert(row.settings?.calls === 6 && row.trial <= trials)
    const { build, sha256 } = row.settings
    assert(build === 'baseline' || build === 'candidate' || build === 'bundled')
    const key = build === 'baseline' ? 'baseline' : 'candidate'
    const version = row.bundle?.version
    assert(version && /^\d+\.\d+\.\d+$/.test(version) && sha256 === configuration[`${key}Sha256`])
    assert(!versions.has(key) || versions.get(key) === version, 'Mixed package versions.')
    versions.set(key, version)
    if (row.status === 'ok') {
      const current = row.versions?.node
      assert(current && /^v\d+\.\d+\.\d+$/.test(current) && (!node || node === current))
      node = current
    }
    jobs.add(row.job)
  }
  const baseline = versions.get('baseline')
  const candidate = versions.get('candidate')
  assert(node && baseline && candidate)
  const results = []
  for (const job of [...jobs].sort()) {
    for (const { architecture, memoryMB } of sizes) {
      const mode = architecture === 'arm64' ? 'lambda-arm64' : 'lambda'
      const group = rows.filter(
        (row) => row.job === job && row.mode === mode && row.settings?.limitMB === memoryMB,
      )
      if (!group.length) continue
      const summary = (build: Build) =>
        cell(
          group.filter((row) => row.settings?.build === build),
          trials,
        )
      results.push({
        job,
        architecture,
        memoryMB,
        baseline: summary('baseline'),
        candidate: summary('candidate'),
        bundled: summary('bundled'),
      })
    }
  }
  assert(results.length * 3 * trials === rows.length, 'Unexpected Lambda size or architecture.')
  return { date: created.slice(0, 10), runtime, node, baseline, candidate, commit, rows: results }
}

if (import.meta.main) {
  const [, , file, commit] = process.argv
  assert(file && commit, 'node benchmark/aws-lambda/summary.ts RESULT.json COMMIT')
  const data = summarize(JSON.parse(readFileSync(file, 'utf8')), commit)
  const formatted = execFileSync(
    process.execPath,
    ['node_modules/@biomejs/biome/bin/biome', 'format', '--stdin-file-path=lambda-results.json'],
    { input: JSON.stringify(data) },
  )
  assert(formatted.length < 30_000, 'Lambda summary must be under 30 KB.')
  writeFileSync(
    new URL('../../docs-astro/src/data/lambda-results.json', import.meta.url),
    formatted,
  )
}
