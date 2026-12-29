import { readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { cgroupKeys, memoryKeys, type Result, type Row, readResult } from './result.ts'

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const high = sorted[middle]
  if (high === undefined) return null
  return sorted.length % 2 ? high : ((sorted[middle - 1] ?? high) + high) / 2
}
function range(values: number[], unit = 1) {
  const mid = median(values)
  if (mid === null) return '-'
  const first = Math.min(...values),
    last = Math.max(...values)
  const fmt = (n: number) => (n / unit).toFixed(1)
  return values.length === 1 ? fmt(mid) : `${fmt(mid)} [${fmt(first)},${fmt(last)}]`
}
const mib = 1048576

export function paired(rows: Row[], older = 'baseline', newer = 'candidate') {
  const table: {
    group: string
    metric: string
    pairs: number
    omitted: number
    output: 'same' | 'changed'
    before: string
    after: string
    delta: string
    mark: string
  }[] = []
  const groups = Map.groupBy(rows, (r) =>
    [r.job, r.mode, r.settings?.limitMB, r.pass].filter(Boolean).join(' '),
  )
  for (const [group, cells] of groups) {
    const trials = Map.groupBy(cells, (r) => r.trial)
    const pairs: { before: Row; after: Row }[] = []
    for (const trial of trials.values()) {
      const before = trial.find((r) => r.settings?.build === older)
      const after = trial.find((r) => r.settings?.build === newer)
      if (
        trial.length === new Set(trial.map((r) => r.settings?.build)).size &&
        before?.status === 'ok' &&
        after?.status === 'ok' &&
        before.api === after.api &&
        before.destination === after.destination &&
        before.location === after.location &&
        before.settings?.calls === after.settings?.calls &&
        before.settings?.warmup === after.settings?.warmup &&
        before.settings?.cpuLimitMs === after.settings?.cpuLimitMs &&
        before.settings?.subRequests === after.settings?.subRequests &&
        isDeepStrictEqual(before.input, after.input) &&
        isDeepStrictEqual(before.versions, after.versions) &&
        before.check?.kind === after.check?.kind
      )
        pairs.push({ before, after })
    }
    const output = pairs.every(({ before, after }) => before.check?.digest === after.check?.digest)
      ? 'same'
      : 'changed'
    function metric(name: string, get: (r: Row) => number | null | undefined, unit = 1) {
      const baseline: number[] = [],
        candidate: number[] = [],
        changes: number[] = []
      for (const pair of pairs) {
        const a = get(pair.before),
          b = get(pair.after)
        if (a == null || b == null) continue
        baseline.push(a)
        candidate.push(b)
        changes.push(b - a)
      }
      if (!changes.length) return
      const noise = Math.min(...changes) <= 0 && Math.max(...changes) >= 0
      table.push({
        group,
        metric: name,
        pairs: changes.length,
        omitted: trials.size - changes.length,
        output,
        before: range(baseline, unit),
        after: range(candidate, unit),
        delta: range(changes, unit),
        mark: changes.length < 5 ? '<5' : noise ? '~' : '',
      })
    }
    metric('first ms', (r) => r.timing?.firstMs)
    metric('warm ms', (r) => median(r.timing?.warmMs ?? []))
    metric('CPU ms per pass', (r) => r.measurements?.cpuMs)
    metric('calls/s', (r) => r.measurements?.callsPerSecond)
    metric('read bytes', (r) => r.measurements?.readBytes)
    metric('output bytes', (r) => r.measurements?.outputBytes)
    metric('RSS MiB', (r) => r.memory?.processPeakRssBytes, mib)
    metric('host MiB', (r) => r.memory?.hostSampleBytes, mib)
    metric('guest MiB', (r) => r.memory?.guestSampleBytes, mib)
    metric('cgroup MiB', (r) => r.memory?.cgroupPeakBytes, mib)
    metric('init ms', (r) => r.measurements?.firstInitMs)
    metric('load ms', (r) => (r.location === 'deployed' ? r.timing?.loadMs : null))
    metric('first billed ms', (r) => r.measurements?.firstBilledMs)
    metric('warm billed ms', (r) => r.measurements?.warmBilledMs)
    metric('Lambda MiB', (r) => r.measurements?.maxMemoryBytes, mib)
  }
  return table
}
function quote(value: unknown) {
  if (value === undefined || value === null) return ''
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  return `"${/^[=+@\-\t\r]/.test(text) ? "'" : ''}${text.replaceAll('"', '""')}"`
}
export function csv(result: Result) {
  const header = [
    'job',
    'mode',
    'trial',
    'pass',
    'status',
    'expected',
    'reason',
    'loadMs',
    'firstMs',
    'warmMs',
    ...memoryKeys,
    ...cgroupKeys,
    'location',
    'api',
    'destination',
    'input',
    'bundle',
    'settings',
    'check',
    'versions',
    'measurements',
    'unavailable',
    'label',
    'configuration',
  ]
  const lines = result.rows.map((r) =>
    [
      r.job,
      r.mode,
      r.trial,
      r.pass,
      r.status,
      r.expected,
      r.reason,
      r.timing?.loadMs,
      r.timing?.firstMs,
      r.timing?.warmMs,
      ...[...memoryKeys, ...cgroupKeys].map((k) => r.memory?.[k]),
      r.location,
      r.api,
      r.destination,
      r.input,
      r.bundle,
      r.settings,
      r.check,
      r.versions,
      r.measurements,
      r.unavailable,
      result.label,
      result.configuration,
    ]
      .map(quote)
      .join(','),
  )
  return `${[header.join(','), ...lines].join('\n')}\n`
}

export function completion(result: Result) {
  const planned = result.configuration?.planned
  const incomplete = typeof planned === 'number' && planned !== result.rows.length
  const failed = incomplete || result.rows.some((r) => !r.expected || r.status === 'wrong')
  return { planned, incomplete, failed }
}

export function report(file: string, csvFile?: string, site?: string) {
  const result = readResult(JSON.parse(readFileSync(file, 'utf8')))
  const groups = Map.groupBy(result.rows, (r) =>
    [r.settings?.build, r.job, r.mode, r.settings?.limitMB, r.pass, r.status]
      .filter(Boolean)
      .join(' '),
  )
  const summary = []
  for (const [group, rows] of groups) {
    const metric = (get: (r: Row) => number | null | undefined, unit = 1) =>
      range(
        rows.flatMap((r) => get(r) ?? []),
        unit,
      )
    summary.push({
      group,
      n: rows.length,
      firstMs: metric((r) => r.timing?.firstMs),
      warmMs: range(rows.flatMap((r) => r.timing?.warmMs ?? [])),
      ...(rows[0]?.settings?.forcedGC && {
        reservedBytes: metric((r) => r.memory?.managedRequiredBytes),
        liveSampleBytes: metric((r) => r.measurements?.managedSampleBytes),
        forcedGC: true,
      }),
      rssMiB: metric((r) => r.memory?.processPeakRssBytes, mib),
      ...(rows.some((r) => r.measurements?.splitMs) && {
        'in+run+out ms': ['splitInMs', 'splitRunMs', 'splitOutMs']
          .map((key) => median(rows.flatMap((r) => r.measurements?.[key] ?? []))?.toFixed(1))
          .join(' + '),
      }),
      hostMiB: metric((r) => r.memory?.hostSampleBytes, mib),
      guestMiB: metric((r) => r.memory?.guestSampleBytes, mib),
      cgroupMiB: metric((r) => r.memory?.cgroupPeakBytes, mib),
      reason: rows[0]?.reason ?? '',
    })
  }
  console.table(summary)
  if (result.rows.some((r) => r.settings?.build === 'baseline')) {
    const comparison = paired(result.rows)
    for (const build of ['baseline', 'candidate']) {
      const row = result.rows.find((r) => r.settings?.build === build && r.bundle)
      if (row) console.log(build, row.settings?.source, row.bundle?.version, row.settings?.sha256)
    }
    console.log('Matched trials. Median [min,max]. Warm uses one median per trial.')
    console.log(
      'Delta is after minus before. ~ includes zero in the paired range. <5 needs more pairs. Changed output passed its own check.',
    )
    if (comparison.length) console.table(comparison)
    else console.log('No matching measurements.')
    if (result.rows.some((r) => r.settings?.build === 'bundled')) {
      console.log('The candidate as an installed package, and bundled into one file.')
      console.table(paired(result.rows, 'candidate', 'bundled'))
    }
  }
  const { planned, incomplete, failed } = completion(result)
  console.log(
    file,
    result.rows.length,
    'of',
    planned ?? 'unknown',
    'rows',
    incomplete ? '(incomplete)' : '',
  )
  if (csvFile) writeFileSync(csvFile, csv(result), { flag: 'wx' })
  if (site) writeFileSync(site, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' })
  if (failed) process.exitCode = 1
}
