import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import manifest from '../../capabilities/manifest.json' with { type: 'json' }
import { type browsers, message } from './browsers.ts'
import type { FileResult } from './files.ts'
import type { Format } from './formats.ts'

export function damaged(log: string, family: string) {
  const summary = log
    .trim()
    .split(/^Seed \d+: /mu)
    .at(-1)
  if (!summary?.startsWith('{') || !/\}\s*\}$/u.test(summary) || summary === log.trim())
    return { pass: false, reason: 'Supply a complete fuzz-formats log with --fuzz.' }
  for (const m of summary.matchAll(
    /(\w+):\s*\{\s*files: (\d+),\s*opened: (\d+),\s*findings: (\d+)\s*\}/gu,
  )) {
    if (m[1] !== family) continue
    const files = Number(m[2]),
      opened = Number(m[3]),
      findings = Number(m[4])
    return {
      pass: Number.isSafeInteger(files) && files >= 200000 && opened <= files && findings === 0,
      files,
      opened,
      findings,
    }
  }
  return { pass: false, reason: `No completed run for ${family}` }
}
/** The version that a guide asks for changes with a release and is no claim about the format. */
export const withoutVersion = (text: string) =>
  text.replaceAll(/a version after \d+\.\d+\.\d+|version \d+\.\d+\.\d+ or newer/gu, 'a version')
export function fingerprint(f: Format) {
  const entries = [...manifest.scientificReaders, ...manifest.codecs].filter((x) =>
    f.manifest.includes(x.id),
  )
  if (entries.length !== f.manifest.length) throw Error('Missing manifest entry')
  return createHash('sha256')
    .update(withoutVersion(readFileSync(f.guide, 'utf8')))
    .update(withoutVersion(JSON.stringify(entries)))
    .update(JSON.stringify(f.tests))
    .digest('hex')
}
export function passedTests(data: unknown) {
  const passed = new Set<string>()
  if (
    typeof data !== 'object' ||
    data === null ||
    !('testResults' in data) ||
    !Array.isArray(data.testResults)
  )
    return passed
  const suites: unknown[] = data.testResults
  for (const suite of suites) {
    if (
      !suite ||
      typeof suite !== 'object' ||
      !('name' in suite) ||
      typeof suite.name !== 'string' ||
      !('assertionResults' in suite) ||
      !Array.isArray(suite.assertionResults)
    )
      continue
    const cases: unknown[] = suite.assertionResults
    for (const test of cases) {
      if (
        test &&
        typeof test === 'object' &&
        'status' in test &&
        test.status === 'passed' &&
        'title' in test &&
        typeof test.title === 'string'
      )
        passed.add(`${suite.name.split('/').pop()} ${test.title}`)
    }
  }
  return passed
}
function claims(f: Format) {
  const actual = fingerprint(f)
  const paths = Object.keys(f.tests).map((n) => `tests/${n}.test.ts`)
  const out = execFileSync(
    process.execPath,
    [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--project',
      'fast',
      '--maxWorkers=1',
      '--reporter=json',
      ...paths,
    ],
    { timeout: 150000, encoding: 'utf8', maxBuffer: 8 << 20 },
  )
  const passed = passedTests(JSON.parse(out))
  const missing: string[] = []
  let count = 0
  for (const [suite, tests] of Object.entries(f.tests))
    for (const [variant, title] of Object.entries(tests)) {
      count++
      if (!passed.has(`${suite}.test.ts ${title}`)) missing.push(`${variant} needs ${title}`)
    }
  if (actual !== f.claims)
    missing.push('Review the changed guide or manifest and update the named tests.')
  return { pass: count > 0 && !missing.length, count, missing, actual, tests: f.tests }
}
function attempt<T extends { pass: boolean }>(check: () => T) {
  try {
    return check()
  } catch (e) {
    return { pass: false, reason: message(e) }
  }
}
export function report(
  name: string,
  f: Format,
  files: FileResult[],
  errors: string[],
  engines: Awaited<ReturnType<typeof browsers>>,
  log?: string,
) {
  log ??= ['artifacts/fuzz-formats.log', '../work/next/fuzz/second.log'].find((path) =>
    existsSync(path),
  )
  const ok = files.filter((x) => x.opened || x.missing)
  const writers = [...new Set(ok.map((x) => x.writer.toLowerCase()).filter(Boolean))]
  const opened = files.filter((x) => x.opened)
  const pixels = opened.filter((x) => x.hashes.length)
  const complete = errors.length === 0 && ok.length === files.length && pixels.length > 0
  const comparisons = opened.flatMap((x) => x.comparisons)
  const absent = f.required.filter(
    (name) => !comparisons.some((c) => c.name === name || c.name.startsWith(`${name} `)),
  )
  const matched = comparisons.filter((x) => x.pass).length
  const regions = pixels.reduce((n, x) => n + x.regions, 0)
  const planes = pixels.reduce((n, x) => n + x.hashes.length, 0)
  const rows = {
    independent: {
      absent,
      pass:
        complete &&
        !absent.length &&
        matched === comparisons.length &&
        opened.every((x) => !x.differences.length && x.comparisons.length > 0),
      matched,
      total: comparisons.length,
      errors: opened.reduce((n, x) => n + x.differences.length, 0),
    },
    real: {
      pass: complete && !ok.some((x) => x.writerError) && ok.length >= 20 && writers.length >= 5,
      total: files.length,
      opened: opened.length,
      missing: ok.length - opened.length,
      writers,
    },
    damaged: attempt(() => damaged(log ? readFileSync(log, 'utf8') : '', f.family)),
    regions: { pass: complete && regions === planes * 5, regions, planes },
    limits: attempt(() => {
      const bytes = Number(
        execFileSync(process.execPath, ['scripts/format-check/limit.ts', name], {
          encoding: 'utf8',
          timeout: 30000,
        }).trim(),
      )
      return { pass: Number.isSafeInteger(bytes) && bytes >= 0 && bytes < 64 << 20, bytes }
    }),
    browsers: {
      pass:
        complete &&
        Object.keys(engines).length === 3 &&
        Object.values(engines).every(
          (r) => r.matched === files.length && r.pixels === pixels.length && !r.errors.length,
        ),
      engines,
    },
    claims: attempt(() => claims(f)),
    review: {
      pass:
        f.review.clear &&
        /^\d{4}-\d\d-\d\d$/u.test(f.review.date) &&
        f.review.plan.startsWith('docs/architecture/find-compare-read.md#'),
      ...f.review,
    },
  }
  return {
    name,
    date: new Date().toISOString().slice(0, 10),
    pass: Object.values(rows).every((r) => r.pass),
    rows,
    files,
    errors,
  }
}
