import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, release } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { build } from 'esbuild'
import { problem } from '../isolates/cell.mts'
import { hash } from '../isolates/check.mts'
import { description, prepare, type Target, target } from '../isolates/prepare.mts'
import { type Result, type Row, readResult, schema } from '../isolates/result.ts'
import { jobs } from './local-handler.ts'

const tiers = [128, 256, 512, 1024, 1769, 2048]

async function png(t: Target, input: string) {
  const data = readFileSync(input)
  const sha256 = hash(data)
  assert.equal(
    sha256,
    '3cb67d0ce361dbbf1d44b8e280db8a7bb68fe4e33566837ddfe64809d38e60c5',
    'Expected rgba-gradient-4000x3000.png',
  )
  const assets = t.consumer
  symlinkSync(resolve(input), join(assets, 'png-resize-jpeg.bin'))
  const file = join(assets, 'png-resize-jpeg.mjs')
  const result = await build({
    entryPoints: [join(import.meta.dirname, 'png.ts')],
    outfile: file,
    tsconfigRaw: {},
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    metafile: true,
  })
  const code = readFileSync(file)
  const imports = Object.values(result.metafile.outputs).flatMap((output) => output.imports)
  assert(imports.length)
  const entries = imports.map((item) => {
    const path = relative(t.root, createRequire(file).resolve(item.path))
    assert(path.startsWith('dist/'), 'PNG job resolved outside candidate')
    return path
  })
  return {
    assets,
    bundle: {
      version: t.version,
      path: entries.join(', '),
      sha256: hash(code),
      bytes: code.length,
    },
    input: { id: 'rgba-gradient-4000x3000', bytes: data.length, sha256 },
  }
}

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
      const prepared =
        job === 'png-resize-jpeg'
          ? await png(t, gradient)
          : { ...(await prepare(t, job, true)), input: description(job) }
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
          api:
            job === 'page'
              ? 'purejsimage/pdf-pages'
              : job === 'thumbnail'
                ? 'purejsimage/browser'
                : 'purejsimage',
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
