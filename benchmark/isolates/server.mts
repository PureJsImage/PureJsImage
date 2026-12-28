import assert from 'node:assert/strict'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { argumentsForCell, failure, rss, samples } from './adapter.mts'
import { record } from './result.ts'

async function run() {
  const { mode, job, file, bytes, calls, inputMs } = argumentsForCell()
  const { timing, measurements, call, checks } = samples(job)
  measurements.inputMs = inputMs
  const idle = rss('self', 'VmRSS')
  if (idle) measurements.idleRssBytes = idle
  const start = performance.now()
  const module: unknown = await import(pathToFileURL(file).href)
  timing.loadMs = performance.now() - start
  assert(record(module) && typeof module.run === 'function')
  for (let i = 0; i < calls; i++) {
    const cpu = mode.startsWith('node') ? process.cpuUsage() : null
    const before = performance.now()
    const result: unknown = await module.run(bytes)
    const ms = performance.now() - before
    if (cpu) {
      const used = process.cpuUsage(cpu)
      measurements.cpuMs = (measurements.cpuMs ?? 0) + (used.user + used.system) / 1000
    }
    call(ms, result)
  }
  const after = rss('self', 'VmRSS')
  if (after) measurements.afterRssBytes = after
  const versions: Record<string, string> = {}
  if (mode === 'bun') versions.bun = process.versions.bun ?? 'unknown'
  else {
    versions.v8 = process.versions.v8
    if (mode === 'deno') versions.deno = process.versions.deno ?? 'unknown'
    else versions.node = process.version
  }
  console.log(
    JSON.stringify({
      timing,
      checks,
      versions,
      measurements,
      memory: { processPeakRssBytes: rss('self', 'VmHWM') },
    }),
  )
}
await run().catch(failure)
