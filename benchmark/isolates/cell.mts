import { type SpawnSyncReturns, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hash, type Job, proofs, stressChecks } from './check.mts'
import { earlier } from './extra.mts'
import {
  cgroupKeys,
  isMemory,
  isTiming,
  measurements,
  memoryKeys,
  type Row,
  record,
  type Status,
  strings,
} from './result.ts'

export const workers = ['direct', 'agent', 'binding']
export const hosts = [
  'bare',
  'isolated-vm',
  'chromium-page',
  'chromium-worker',
  'firefox',
  'webkit',
  'cgroup',
]
export const modes = ['node', 'node-public', 'deno', 'bun', ...workers, ...hosts]
const here = import.meta.dirname

function brief(reason: string) {
  return reason
    .split('\n')[0]
    ?.replace(/(?:file:\/\/)?\/[^\s]+/g, '[path]')
    .slice(0, 200)
}
export function problem(row: Row, status: Status, reason: string): Row {
  const expected = status === 'untested' || status === 'skipped'
  return { ...row, status, expected, reason: brief(reason) || status }
}
function failure(row: Row, error: unknown) {
  if (!record(error) || typeof error.message !== 'string' || !error.message.trim())
    return problem(row, 'failed', 'Invalid adapter error')
  const reason =
    typeof error.missing === 'string' ? `${error.missing} ${error.message}` : error.message
  switch (error.code) {
    case 'WRONG':
      return problem(row, 'wrong', reason)
    case 'LIMIT_EXCEEDED':
    case 'REFUSED':
      return problem(row, 'refused', reason)
    case 'UNTESTED':
      return problem(row, 'untested', reason)
    case 'SKIPPED':
      return problem(row, 'skipped', reason)
    case 'TIMEOUT':
      return problem(row, 'timeout', reason)
    case 'KILLED':
      return problem(row, 'killed', reason)
    case 'MISSING_CAPABILITY':
      return problem(row, 'missing-capability', reason)
    case 'UNSUPPORTED_OPERATION':
      if (error.missing) return problem(row, 'missing-capability', reason)
  }
  return problem(row, 'failed', reason)
}

export function outcome(
  row: Row,
  job: Job,
  result: Pick<SpawnSyncReturns<string>, 'signal' | 'status' | 'error' | 'stdout' | 'stderr'>,
  adapterMs?: number,
): Row {
  const error = result.error
  if (error && 'code' in error) {
    if (error.code === 'ETIMEDOUT')
      return problem(row, 'timeout', 'Adapter exceeded its time limit')
    if (error.code === 'ENOENT' && ['deno', 'bun'].includes(row.mode))
      return problem(row, 'untested', `${row.mode} is not installed`)
  }
  if (result.signal) return problem(row, 'killed', result.signal)
  if (error) return problem(row, 'failed', error.message)
  if (result.status !== 0)
    return problem(
      row,
      'failed',
      result.stderr?.match(/^.*Error: .*$/m)?.[0] || `Exit ${result.status}`,
    )
  let data: unknown
  try {
    data = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '')
  } catch {
    return problem(row, 'failed', 'Invalid adapter output')
  }
  if (!record(data)) return problem(row, 'failed', 'Expected an adapter result')
  if ('error' in data) return failure(row, data.error)
  const calls = row.settings?.calls
  const stress = row.job === 'stress'
  let proof = stress ? { kind: 'jpeg-series', digest: hash(stressChecks.join('')) } : proofs[job]
  const old = row.settings?.build === 'baseline' && !stress ? earlier[job] : undefined
  if (old && Array.isArray(data.checks) && data.checks[0] === old) proof = { ...proof, digest: old }
  if (
    !Array.isArray(data.checks) ||
    data.checks.length !== calls ||
    data.checks.some(
      (digest: unknown, i: number) => digest !== (stress ? stressChecks[i] : proof.digest),
    )
  )
    return problem(row, 'wrong', `Expected ${calls} matching ${proof.kind} checks`)
  if (stress && row.mode === 'agent') {
    if (
      !strings(data.instances) ||
      !data.instances.hostInstance ||
      !data.instances.guestInstance ||
      !row.settings
    )
      return problem(row, 'failed', 'Missing stress instance IDs')
    row = {
      ...row,
      settings: {
        ...row.settings,
        hostInstance: data.instances.hostInstance,
        guestInstance: data.instances.guestInstance,
      },
    }
  }
  const { timing, versions } = data
  if (
    !isTiming(timing) ||
    !record(data.memory) ||
    !strings(versions) ||
    !calls ||
    (row.pass === 'time' && (timing.firstMs === null || timing.warmMs.length !== calls - 1)) ||
    (row.pass === 'memory' &&
      (timing.firstMs !== null || timing.warmMs.length || timing.loadMs !== null))
  )
    return problem(row, 'failed', 'Invalid adapter measurements')
  const counters = data.memory
  const memory: Record<string, unknown> = Object.fromEntries(
    memoryKeys.map((key) => [key, counters[key] ?? null]),
  )
  for (const key of cgroupKeys) if (key in counters) memory[key] = counters[key]
  const extra = data.measurements ?? {}
  if (!isMemory(memory) || !measurements(extra))
    return problem(row, 'failed', 'Invalid memory or counter value')
  if (row.settings?.forcedGC) {
    if (!memory.managedRequiredBytes || !extra.managedSampleBytes || !extra.forcedCollections)
      return problem(row, 'failed', 'Missing managed samples')
    row = { ...row, settings: { ...row.settings, maxManagedBytes: memory.managedRequiredBytes } }
  }
  const unavailable: Record<string, string> = {}
  const elapsed = (timing.firstMs ?? 0) + timing.warmMs.reduce((a, b) => a + b, 0)
  if (elapsed > 0 && !stress) extra.callsPerSecond = (1000 * calls) / elapsed
  // The split call comes last. Keep it out of the adapter time.
  if (row.pass === 'time' && adapterMs !== undefined)
    extra.adapterMs = adapterMs - (typeof data.afterMs === 'number' ? data.afterMs : 0)
  if (strings(data.unavailable) && data.unavailable.splitMs)
    unavailable.splitMs = brief(data.unavailable.splitMs) || 'No split call'
  for (const key of memoryKeys) {
    if (memory[key] !== null) continue
    if (key === 'processPeakRssBytes')
      unavailable[key] =
        row.pass === 'memory'
          ? 'Separate timing pass'
          : row.mode === 'deno'
            ? 'Deno restricts access to procfs'
            : 'No process high-water reading'
    else if (key === 'managedRequiredBytes') unavailable[key] = 'No managed plan'
    else if (key === 'cgroupPeakBytes') unavailable[key] = 'No cgroup reading'
    else
      unavailable[key] = row.pass === 'time' ? 'No inspector in timing pass' : 'No separate isolate'
  }
  if (timing.loadMs === null) unavailable.loadMs = 'No separate load trial'
  if (timing.firstMs === null)
    unavailable.firstMs = row.settings?.forcedGC
      ? 'Forced garbage collection'
      : 'Inspector attached'
  if (extra.cpuMs === undefined) unavailable.cpuMs = 'No CPU counter for this pass'
  return {
    ...row,
    status: 'ok',
    expected: true,
    reason: null,
    timing,
    memory,
    check: { kind: proof.kind, digest: proof.digest },
    versions,
    measurements: extra,
    unavailable,
  }
}

export function trialEnvironment(parent: NodeJS.ProcessEnv) {
  const env = { ...parent }
  for (const key of Object.keys(env)) {
    if (/^(?:NODE_|BUN_|DENO_|JSC_|V8_|UV_THREADPOOL_SIZE$)/i.test(key)) delete env[key]
  }
  env.NODE_DISABLE_COMPILE_CACHE = '1'
  return env
}

export function invoke(row: Row, job: Job, assets: string) {
  const mode = row.mode
  const host = hosts.includes(mode)
  const adapter = join(
    here,
    row.api?.startsWith('browser.')
      ? 'conversion.mts'
      : row.job === 'stress'
        ? 'stress.mts'
        : host
          ? existsSync(join(here, 'hosts', `${mode}.mts`))
            ? `hosts/${mode}.mts`
            : 'hosts/run.mts'
          : workers.includes(mode)
            ? 'workerd.mts'
            : 'server.mts',
  )
  if (!existsSync(adapter))
    return problem(row, host ? 'untested' : 'failed', `Adapter unavailable for ${mode}`)
  if (
    workers.includes(mode) &&
    !existsSync(join(here, '../../examples/cloudflare-dynamic-worker/node_modules/miniflare'))
  )
    return problem(row, 'untested', 'Install the locked Dynamic Worker example tools')
  const bin =
    mode === 'deno' ? (process.env.DENO_BIN ?? 'deno') : mode === 'bun' ? 'bun' : process.execPath
  const args =
    row.job === 'stress' || row.settings?.forcedGC
      ? ['--expose-gc']
      : mode === 'deno'
        ? [
            'run',
            '--no-config',
            '--node-modules-dir=manual',
            '--cached-only',
            '--no-prompt',
            '--allow-read',
            '--allow-env=PJI_ASSETS',
          ]
        : mode === 'bare'
          ? ['--experimental-vm-modules']
          : mode === 'isolated-vm'
            ? ['--no-node-snapshot']
            : []
  const calls = row.settings?.calls ?? 1
  // Chrome puts a Unix socket under TMPDIR. Give it a folder of its own with a short
  // name while the adapter and Chrome are alive, even if the caller used a long path.
  const chrome = mode === 'chromium-page' || mode === 'chromium-worker'
  const temporary =
    chrome && process.platform === 'linux' && existsSync('/proc/self/fd')
      ? mkdtempSync(join(tmpdir(), 'chrome-'))
      : undefined
  const fd = temporary === undefined ? undefined : openSync(temporary, 'r')
  try {
    const start = performance.now()
    const result = spawnSync(bin, [...args, adapter, mode, job, String(calls), row.pass], {
      env: {
        ...trialEnvironment(process.env),
        ...(mode === 'deno' && { DENO_DIR: mkdtempSync(join(assets, 'deno-')) }),
        PJI_ASSETS: assets,
        ...(fd !== undefined && { TMPDIR: `/proc/${process.pid}/fd/${fd}` }),
        ...(row.settings?.limitMB && { PJI_LIMIT_MB: String(row.settings.limitMB) }),
      },
      timeout: row.job === 'stress' ? 60000 : 30000 + calls * 10000,
      killSignal: 'SIGKILL',
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    })
    return outcome(row, job, result, performance.now() - start)
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (temporary !== undefined)
      rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
