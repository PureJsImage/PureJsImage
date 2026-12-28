import { readFileSync, writeFileSync } from 'node:fs'
import { cgroupKeys, memoryKeys, type Result, type Row, readResult } from './result.ts'

function range(values: number[], unit = 1) {
  if (!values.length) return '-'
  const sorted = values.toSorted((a, b) => a - b)
  const first = sorted.at(0) ?? 0,
    last = sorted.at(-1) ?? 0
  const median =
    ((sorted[Math.floor((sorted.length - 1) / 2)] ?? 0) +
      (sorted[Math.floor(sorted.length / 2)] ?? 0)) /
    2
  const fmt = (n: number) => (n / unit).toFixed(1)
  return values.length === 1 ? fmt(median) : `${fmt(median)} [${fmt(first)},${fmt(last)}]`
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

export function report(file: string, csvFile?: string, site?: string) {
  const result = readResult(JSON.parse(readFileSync(file, 'utf8')))
  const groups = Map.groupBy(result.rows, (r) =>
    [r.settings?.build, r.job, r.mode, r.settings?.limitMB, r.pass, r.status]
      .filter(Boolean)
      .join(' '),
  )
  const mib = 1048576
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
      rssMiB: metric((r) => r.memory?.processPeakRssBytes, mib),
      hostMiB: metric((r) => r.memory?.hostSampleBytes, mib),
      guestMiB: metric((r) => r.memory?.guestSampleBytes, mib),
      cgroupMiB: metric((r) => r.memory?.cgroupPeakBytes, mib),
      reason: rows[0]?.reason ?? '',
    })
  }
  console.table(summary)
  const planned = result.configuration?.planned
  const incomplete = typeof planned === 'number' && planned !== result.rows.length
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
  if (incomplete || result.rows.some((r) => !r.expected || r.status === 'wrong'))
    process.exitCode = 1
}
