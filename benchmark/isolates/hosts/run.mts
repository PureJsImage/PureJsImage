import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isMainThread, parentPort, Worker } from 'node:worker_threads'
import { failure, measure, split, type Trial } from './result.ts'

// node benchmark/isolates/hosts/run.mts MODE JOB CALLS PASS
// PJI_ASSETS points to the runner's JOB.mjs and JOB.bin. PJI_LIMIT_MB selects the host limit.
async function bare() {
  const worker = new Worker(import.meta.filename, {
    argv: process.argv.slice(2),
    execArgv: ['--experimental-vm-modules'],
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void worker.terminate()
  }, 60000)
  try {
    let result: unknown
    worker.once('message', (value: unknown) => {
      result = value
    })
    const [exit] = await once(worker, 'exit')
    if (timedOut) return { error: { code: 'TIMEOUT', message: 'Bare worker timed out' } }
    assert.equal(exit, 0)
    assert(result)
    return result
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}

function scope(limit: number) {
  const result = spawnSync(
    'systemd-run',
    [
      '--user',
      '--scope',
      '--quiet',
      '-p',
      `MemoryMax=${limit}M`,
      '-p',
      'MemorySwapMax=0',
      process.execPath,
      import.meta.filename,
      ...process.argv.slice(2),
      '--inside',
    ],
    { encoding: 'utf8' },
  )
  if (result.error) throw result.error
  if (result.signal) return { error: { code: 'KILLED', message: result.signal } }
  if (result.status !== 0)
    return {
      error: {
        code: 'FAILED',
        message: result.stderr.trim() || `systemd-run exited ${result.status}`,
      },
    }
  const output: unknown = JSON.parse(result.stdout)
  return output
}

async function restricted(trial: Trial, path: string, limit: number) {
  const group = readFileSync('/proc/self/cgroup', 'utf8').match(/^0::(\/.*)$/mu)?.[1]
  assert(group)
  const read = (file: string) => readFileSync(join('/sys/fs/cgroup', group, file), 'utf8').trim()
  const cgroupMaxBytes = Number(read('memory.max'))
  const cgroupSwapMaxBytes = Number(read('memory.swap.max'))
  assert.equal(cgroupMaxBytes, limit * 1024 ** 2)
  assert.equal(cgroupSwapMaxBytes, 0)
  const start = performance.now()
  const module: unknown = await import(pathToFileURL(path).href)
  assert(
    module && typeof module === 'object' && 'run' in module && typeof module.run === 'function',
  )
  const { run } = module
  const result = await measure(trial, start, () => run(trial.input))
  const cgroupPeakBytes = Number(read('memory.peak'))
  assert(Number.isSafeInteger(cgroupPeakBytes) && cgroupPeakBytes > 0)
  // These are end-of-run charges. The kernel records only the combined peak.
  const stat = read('memory.stat')
  const charge = (key: string) => {
    const value = stat.match(new RegExp(`^${key} ([0-9]+)$`, 'm'))?.[1]
    return value === undefined ? null : Number(value)
  }
  return {
    ...result,
    memory: {
      ...result.memory,
      cgroupMaxBytes,
      cgroupSwapMaxBytes,
      cgroupPeakBytes,
      cgroupAnonBytes: charge('anon'),
      cgroupFileBytes: charge('file'),
      cgroupKernelBytes: charge('kernel'),
    },
  }
}

async function main() {
  const [, , mode, name, count, pass, inside] = process.argv
  const calls = Number(count)
  assert(Number.isSafeInteger(calls) && calls > 0)
  assert(pass === 'time' || pass === 'memory')
  const job = (['empty', 'thumbnail', 'page', 'cite', 'plane'] as const).find((j) => j === name)
  assert(job)
  const limit = Number(process.env.PJI_LIMIT_MB ?? 128)
  if (mode === 'isolated-vm') {
    assert([16, 32, 64, 128].includes(limit))
    if (!process.env.PJI_ISOLATED_VM)
      return {
        error: {
          code: 'UNTESTED',
          message: `isolated-vm is not configured. Run PJI_ASSETS=/path/to/assets PJI_ISOLATED_VM=/path/to/node_modules/isolated-vm PJI_LIMIT_MB=${limit} node --no-node-snapshot benchmark/isolates/hosts/run.mts isolated-vm ${job} ${calls} ${pass}`,
        },
      }
  }
  if (mode === 'cgroup') {
    assert([128, 256, 512, 1024].includes(limit))
    if (!inside) return scope(limit)
    assert(inside === '--inside')
  }
  if (mode === 'bare' && isMainThread) return bare()
  const dir = process.env.PJI_ASSETS
  assert(dir, 'Set PJI_ASSETS to the prepared bundle and input directory')
  const path = resolve(dir, `${job}.mjs`)
  const input = new Uint8Array(readFileSync(resolve(dir, `${job}.bin`)))
  const trial: Trial = {
    job,
    calls,
    pass,
    input,
    code: mode === 'cgroup' ? '' : readFileSync(path, 'utf8'),
  }
  if (mode === 'cgroup') return restricted(trial, path, limit)
  if (mode === 'bare') {
    const { globals, load } = await import('./context.ts')
    const start = performance.now()
    const { exports, file, copyIn } = await load(trial.code, input, globals[job])
    assert('run' in exports && typeof exports.run === 'function')
    const { run } = exports
    let held: Uint8Array
    let value: unknown
    return split(trial, await measure(trial, start, () => run(file)), {
      input() {
        held = copyIn()
      },
      async run() {
        value = await run(held)
      },
      output: () => structuredClone(value),
    })
  }
  if (mode === 'isolated-vm') {
    const { isolated } = await import('./isolated.ts')
    return isolated(trial, limit)
  }
  assert(
    mode === 'chromium-page' ||
      mode === 'chromium-worker' ||
      mode === 'firefox' ||
      mode === 'webkit',
  )
  const { browserTrial } = await import('./browser.ts')
  return browserTrial(trial, mode)
}

const result = await main().catch(failure)
if (parentPort) parentPort.postMessage(result)
else console.log(JSON.stringify(result))
