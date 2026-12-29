import assert from 'node:assert/strict'
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform, release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { hosts, invoke, modes, problem, workers } from './cell.mts'
import { defaults, type Job, jobs } from './check.mts'
import { extra, optional } from './extra.mts'
import { description, prepare, type Target, target } from './prepare.mts'
import { report } from './report.mts'
import { type Pass, type Result, type Row, readResult, schema } from './result.ts'

const api = {
  empty: 'control',
  thumbnail: 'purejsimage/browser',
  page: 'purejsimage/pdf-pages',
  cite: 'purejsimage/cite',
  plane: 'purejsimage/browser',
}
function select<T extends string>(list: string, choices: readonly T[]) {
  if (list === 'all') return [...choices]
  const selected = list.split(',').map((key) => {
    const value = choices.find((v) => v === key)
    assert(value, `Choose from ${choices.join(', ')}`)
    return value
  })
  assert.equal(new Set(selected).size, selected.length, 'Duplicate selection')
  return selected
}
const string = { type: 'string' } as const
const flag = { type: 'boolean' } as const
function options() {
  return parseArgs({
    options: {
      jobs: string,
      modes: string,
      calls: string,
      trials: string,
      out: string,
      label: string,
      package: string,
      checkout: string,
      baseline: string,
      'no-instrument': flag,
      smoke: flag,
      full: flag,
      stress: flag,
      managed: flag,
      convenience: flag,
      report: string,
      csv: string,
      site: string,
      help: flag,
    },
  }).values
}
const targets: Target[] = []
async function main() {
  const v = options()
  if (v.help) {
    console.log(
      `See benchmark/isolates/README.md. Choose --smoke, --full, --stress, --managed, --convenience or --jobs ${jobs.join(',')} --modes ${modes.join(',')} [--calls N --trials N --no-instrument --label NAME --package FILE.tgz | --checkout DIR --baseline FILE.tgz --out FILE]. Export with --report FILE --csv FILE --site FILE.`,
    )
    return
  }
  if (v.report) return report(v.report, v.csv, v.site)
  assert(!(v.package && v.checkout), 'Choose one package or checkout')
  assert([v.full, v.smoke, v.stress].filter(Boolean).length <= 1, 'Choose one preset')
  if (v.stress) assert(!v.jobs && !v.calls, 'Stress uses a fixed JPEG series')
  const selected: readonly Job[] =
    v.jobs === 'all' || (v.full && !v.jobs)
      ? defaults
      : select(v.jobs ?? (v.full ? 'all' : v.smoke ? 'empty' : 'thumbnail'), jobs)
  const runtimes = select(v.modes ?? (v.full ? 'all' : 'node'), modes)
  if (v.stress)
    assert(
      runtimes.every((mode) => mode === 'node' || mode === 'agent'),
      'Stress supports node and agent',
    )
  const managed = ['thumbnail', 'thumbnail-sink', 'png-alpha', 'png-alpha-sink']
  if (v.managed || v.convenience || selected.includes('png-alpha-sink')) {
    assert(
      !v.stress && runtimes.every((mode) => mode === 'node'),
      'Use Node for the conversion pass',
    )
    const choices = v.managed
      ? managed
      : [...managed, 'progressive', 'exif-rotated', 'inspect-large']
    if (v.managed || v.convenience)
      assert(
        selected.every((job) => choices.includes(job)),
        `Choose ${choices.join(', ')}`,
      )
    if (v.managed)
      assert(!v.calls && !v['no-instrument'], 'Managed memory forces GC during one conversion')
  }
  const trials = Number(v.trials ?? (v.baseline ? 7 : 1)),
    calls = v.managed ? 1 : v.stress ? 158 : Number(v.calls ?? (v.smoke ? 1 : 2))
  assert(
    Number.isSafeInteger(trials) &&
      trials > 0 &&
      trials <= 50 &&
      Number.isSafeInteger(calls) &&
      calls > 0 &&
      calls <= 500,
    'Use 1 to 50 trials and 1 to 500 calls',
  )
  const label = v.label ?? (v.package ? 'package' : 'checkout')
  assert(/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,79}$/.test(label), 'Use a short label without paths')
  if (v.baseline) targets.push(target(v.baseline))
  targets.push(target(v.package ?? v.checkout ?? '.'))
  const passes = (mode: string): Pass[] =>
    v.managed
      ? ['memory']
      : !v.stress && workers.includes(mode) && !v['no-instrument']
        ? ['time', 'memory']
        : ['time']
  const plan = runtimes.flatMap((mode) => {
    const limits =
      mode === 'isolated-vm'
        ? [16, 32, 64, 128]
        : mode === 'cgroup'
          ? [128, 256, 512, 1024]
          : [undefined]
    return limits.flatMap((limitMB) => passes(mode).map((pass) => ({ mode, pass, limitMB })))
  })
  const planned = trials * targets.length * selected.length * plan.length
  const result: Result = {
    schema,
    label,
    configuration: {
      platform: platform(),
      arch: arch(),
      kernel: release(),
      cpu: cpus()[0]?.model ?? 'unknown',
      node: process.version,
      nodeCompileCache: false,
      created: new Date().toISOString(),
      jobs: v.stress ? 'stress' : selected.join(','),
      modes: runtimes.join(','),
      trials,
      calls,
      planned,
      instrument: !v.stress && !v['no-instrument'],
      method: v.managed
        ? 'Forced garbage collection at reads, writes and return. Sampled live backing stores exclude caller input. No timing.'
        : 'Fresh process per pass. Times in ms. Worker requests include transport. RSS from Linux VmHWM. Inspector samples heap plus backing storage.',
    },
    rows: [],
  }
  // Nobody else can put a file at this path before us.
  const output = v.out ?? join(mkdtempSync(join(tmpdir(), 'isolates-')), 'result.json')
  writeFileSync(output, JSON.stringify(result), { flag: 'wx' })
  const save = (row: Row) => {
    readResult({ schema, rows: [row] })
    result.rows.push(row)
    const part = `${output}.part-${process.pid}`
    writeFileSync(part, `${JSON.stringify(result)}\n`, { flag: 'wx' })
    renameSync(part, output)
  }
  async function cell(
    t: Target,
    job: Job,
    mode: string,
    trial: number,
    pass: Pass,
    limitMB: number | undefined,
  ) {
    const convenience = Boolean(v.managed || v.convenience || job === 'png-alpha-sink')
    const base: Row = {
      job: v.stress ? 'stress' : job,
      mode,
      trial,
      pass,
      status: 'failed',
      reason: 'No result',
      expected: false,
      location: 'local',
      api: convenience
        ? job === 'inspect-large'
          ? 'browser.inspect'
          : 'browser.convert'
        : optional(job)
          ? extra[job].api
          : api[job],
      destination: job.endsWith('-sink') ? 'sink' : 'collect',
      input: description(job),
      timing: null,
      memory: null,
      unavailable: {},
      settings: {
        build: t === targets.at(-1) ? 'candidate' : 'baseline',
        ...(limitMB && { limitMB }),
        source: t.packed ? 'package' : 'checkout',
        sha256: t.sourceHash,
        ...(mode === 'agent' || mode === 'binding' ? { cpuLimitMs: 3000, subRequests: 4 } : {}),
        ...(v.stress ? { failedProbes: 1, cancelledProbes: 1, maxInFlight: 4 } : {}),
        calls: pass === 'memory' ? 1 : calls,
        ...(v.managed && { forcedGC: true }),
        warmup: !v.managed && pass === 'memory' && mode !== 'direct' ? 1 : 0,
      },
    }
    try {
      if (optional(job) && hosts.includes(mode))
        return problem(base, 'skipped', 'This host adapter accepts only reference jobs')
      if (job === 'webp-wasm' && mode !== 'node-public')
        return problem(base, 'skipped', 'The WASM accelerator is measured only in node-public')
      if (job === 'filing' && !process.env.PJI_FILING)
        return problem(base, 'untested', 'Set PJI_FILING to the 2024 report')
      if (job === 'scan-page' && !process.env.PJI_SCAN_PNG)
        return problem(base, 'untested', 'Set PJI_SCAN_PNG to the Haeckel scan')
      const { assets, bundle } = await prepare(
        t,
        v.stress ? 'stress' : job,
        mode === 'node-public',
        convenience,
      )
      base.bundle = bundle
      return invoke(base, job, assets)
    } catch (error) {
      return problem(base, 'failed', error instanceof Error ? error.message : 'Preparation failed')
    }
  }
  for (let trial = 1; trial <= trials; trial++) {
    for (const job of selected)
      for (const { mode, pass, limitMB } of trial % 2 ? plan : plan.toReversed()) {
        for (const t of trial % 2 ? targets : targets.toReversed()) {
          save(await cell(t, job, mode, trial, pass, limitMB))
        }
      }
  }
  report(output, v.csv, v.site)
}
try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Cannot run matrix')
  process.exitCode = 2
} finally {
  for (const t of targets) t.close()
}
