import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { type Job, jobs, verify } from './check.mts'
import { record, type Timing } from './result.ts'

export function argumentsForCell() {
  const [mode, name, count, pass] = process.argv.slice(2)
  const job = jobs.find((x) => x === name)
  const assets = process.env.PJI_ASSETS
  assert(assets && mode && job && count && (pass === 'time' || pass === 'memory'))
  const file = join(assets, `${job}.mjs`)
  const input = join(assets, `${job}.bin`)
  const start = performance.now()
  const bytes = new Uint8Array(readFileSync(input))
  return {
    job,
    mode,
    calls: Number(count),
    debug: pass === 'memory',
    bytes,
    file,
    inputMs: performance.now() - start,
  }
}

export function rss(pid: string, field: 'VmRSS' | 'VmHWM') {
  try {
    const kb = Number(
      readFileSync(`/proc/${pid}/status`, 'utf8').match(new RegExp(`${field}:\\s+(\\d+) kB`))?.[1],
    )
    if (kb > 0) return kb * 1024
  } catch {}
  return null
}

export function samples(job: Job) {
  const checks: string[] = []
  const timing: Timing = { loadMs: null, firstMs: null, warmMs: [] }
  const measurements: Record<string, number> = {}
  function call(ms: number, answer: unknown) {
    try {
      const checked = verify(job, answer)
      const { digest, bytes } = checked
      if ('readBytes' in checked && typeof checked.readBytes === 'number')
        measurements.readBytes = checked.readBytes
      checks.push(digest)
      measurements.outputBytes = bytes
    } catch {
      throw Object.assign(Error(`Wrong ${job} answer on call ${checks.length + 1}`), {
        code: 'WRONG',
      })
    }
    if (timing.firstMs === null) timing.firstMs = ms
    else timing.warmMs.push(ms)
  }
  return { call, timing, measurements, checks }
}
export function failure(error: unknown) {
  const code = record(error) && typeof error.code === 'string' ? error.code : 'FAILED'
  const message = error instanceof Error ? error.message : String(error)
  const missing = record(error) && record(error.details) ? error.details.missing : undefined
  console.log(JSON.stringify({ error: { code, message: message.slice(0, 240), missing } }))
}
