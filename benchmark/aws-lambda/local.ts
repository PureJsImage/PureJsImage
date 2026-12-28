import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { problem } from '../isolates/cell.mts'
import { target } from '../isolates/prepare.mts'
import { type Result, type Row, readResult, schema } from '../isolates/result.ts'
import { apis, jobs, prepareJob } from './jobs.ts'

const tiers = [128, 256, 512, 1024, 1769, 2048]

function scope(base: Row, dir: string, out: string): Row {
  const result = spawnSync(
    'systemd-run',
    [
      '--user',
      '--scope',
      '--quiet',
      '-p',
      `MemoryMax=${base.settings?.limitMB}M`,
      '-p',
      'MemorySwapMax=0',
      '-p',
      'CPUQuota=100%',
      'unshare',
      '-rn',
      process.execPath,
      join(import.meta.dirname, 'local-handler.ts'),
      JSON.stringify({ schema, rows: [base] }),
      dir,
      out,
    ],
    { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' },
  )
  if (result.error && 'code' in result.error && result.error.code === 'ETIMEDOUT')
    return problem(base, 'timeout', 'Scope exceeded 60 s')
  if (result.signal) return problem(base, 'killed', result.signal)
  if (result.error || result.status !== 0)
    return problem(
      base,
      'failed',
      result.error?.message || result.stderr.trim() || `Exit ${result.status}`,
    )
  try {
    const value: unknown = JSON.parse(result.stdout)
    const row = readResult({ schema, rows: [value] }).rows[0]
    assert(row)
    return row
  } catch {
    return problem(base, 'failed', 'Invalid result from local handler')
  }
}

const [, , archive = '', gradient, out, count = '1'] = process.argv
const trials = Number(count)
assert(
  archive.endsWith('.tgz') && gradient && out && Number.isSafeInteger(trials) && trials > 0,
  'node benchmark/aws-lambda/local.ts PACK.tgz GRADIENT.png NEW_DIRECTORY [TRIALS]',
)
mkdirSync(out)
const t = target(archive)
try {
  const result: Result = {
    schema,
    label: 'Local cgroups only. No Lambda calls.',
    configuration: {
      archiveSha256: t.sourceHash,
      arch: process.arch,
      cpu: cpus()[0]?.model ?? 'unknown',
      kernel: release(),
      created: new Date().toISOString(),
      planned: trials * tiers.length * jobs.length,
    },
    rows: [],
  }
  const assets = await Promise.all(
    jobs.map(async (job) => {
      const prepared = await prepareJob(t, job, gradient)
      console.error(job, t.version, prepared.bundle.path, t.sourceHash)
      return { job, ...prepared }
    }),
  )
  for (let trial = 1; trial <= trials; trial++) {
    for (const limitMB of trial % 2 ? tiers : tiers.toReversed()) {
      for (const { job, bundle, assets: dir, input } of assets) {
        const base: Row = {
          job,
          mode: 'lambda-local',
          location: 'local',
          pass: 'time',
          trial,
          api: apis[job],
          destination: 'collect',
          input,
          bundle,
          settings: {
            calls: 2,
            limitMB,
            swapMaxBytes: 0,
            cpuQuotaPercent: 100,
            sha256: t.sourceHash,
          },
          status: 'untested',
          expected: true,
          reason: 'Pending',
          timing: null,
          memory: null,
          unavailable: {},
        }
        const row = scope(base, dir, out)
        result.rows.push(row)
        console.error(trial, limitMB, job, row.status, row.reason ?? '')
        if (!row.expected) process.exitCode = 1
        writeFileSync(join(out, 'result.json'), JSON.stringify(readResult(result)))
      }
    }
  }
} finally {
  t.close()
}
