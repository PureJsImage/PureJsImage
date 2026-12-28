import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isUint8Array } from 'node:util/types'
import { hash, proofs, verify } from '../isolates/check.mts'
import { type Row, readResult, record } from '../isolates/result.ts'

export const jobs = ['thumbnail', 'png-resize-jpeg', 'page'] as const
type Job = (typeof jobs)[number]
const pngProof = {
  kind: 'jpeg',
  digest: 'a9ba0567f97ff893275600066b9a783f7fac4269aae192ff1580d7192bce5879',
}

function checkedOutput(job: Job, result: unknown) {
  assert(record(result) && Array.isArray(result.pictures) && result.pictures.length === 1)
  const output: unknown = result.pictures[0]
  assert(isUint8Array(output))
  if (job === 'png-resize-jpeg') {
    assert.equal(result.answer, 'image/jpeg')
    assert.equal(hash(output), pngProof.digest)
  } else verify(job, result)
  return output
}

export function limits(read: (file: string) => string, limit: number) {
  const cgroupMaxBytes = Number(read('memory.max'))
  assert.equal(cgroupMaxBytes, limit * 1024 ** 2)
  assert.equal(read('memory.swap.max'), '0')
  const [quota, period] = read('cpu.max').split(' ').map(Number)
  assert(quota && quota > 0 && quota === period, 'Expected CPUQuota=100%')
  return cgroupMaxBytes
}

// The files stand in for object storage. Only the call to run() counts as compute.
export async function handler(
  job: Job,
  run: (bytes: Uint8Array) => Promise<unknown>,
  input: string,
  expectedHash: string,
  destination: string,
) {
  const start = performance.now()
  const bytes = readFileSync(input)
  const readMs = performance.now() - start
  assert.equal(hash(bytes), expectedHash, 'Input changed')
  const cpu = process.cpuUsage()
  const before = performance.now()
  const result: unknown = await run(bytes)
  const operationMs = performance.now() - before
  const { user, system } = process.cpuUsage(cpu)
  const validation = performance.now()
  let output: Uint8Array
  try {
    output = checkedOutput(job, result)
  } catch {
    throw Object.assign(Error(`Wrong ${job} output`), { code: 'WRONG' })
  }
  const validationMs = performance.now() - validation
  const write = performance.now()
  writeFileSync(destination, output)
  const writeMs = performance.now() - write
  return {
    operationMs,
    cpuMs: (user + system) / 1000,
    readMs,
    validationMs,
    writeMs,
    outputBytes: output.length,
  }
}

async function trial(base: Row, dir: string, out: string): Promise<Row> {
  const job = jobs.find((name) => name === base.job)
  const limit = base.settings?.limitMB
  assert(job && typeof limit === 'number')
  const group = readFileSync('/proc/self/cgroup', 'utf8').match(/^0::(\/.*)$/mu)?.[1]
  assert(group)
  const read = (file: string) => readFileSync(join('/sys/fs/cgroup', group, file), 'utf8').trim()
  const cgroupMaxBytes = limits(read, limit)
  const file = join(dir, `${job}.mjs`)
  assert.equal(hash(readFileSync(file)), base.bundle?.sha256)
  const start = performance.now()
  const module: unknown = await import(pathToFileURL(file).href)
  assert(record(module) && typeof module.run === 'function')
  const { run } = module
  const loadMs = performance.now() - start
  const measurements: Record<string, number> = {}
  const times: number[] = []
  for (const phase of ['first', 'warm']) {
    const sample = await handler(
      job,
      (bytes) => run(bytes),
      join(dir, `${job}.bin`),
      base.input.sha256,
      join(out, job + (job === 'page' ? '.png' : '.jpg')),
    )
    times.push(sample.operationMs)
    for (const [name, value] of Object.entries(sample))
      measurements[phase + name.charAt(0).toUpperCase() + name.slice(1)] = value
    measurements[`${phase}PeakRssBytes`] = process.resourceUsage().maxRSS * 1024
    measurements[`${phase}CgroupPeakBytes`] = Number(read('memory.peak'))
  }
  const [firstMs, ...warmMs] = times
  assert(firstMs !== undefined)
  return {
    ...base,
    status: 'ok',
    reason: null,
    expected: true,
    timing: { loadMs, firstMs, warmMs },
    check: job === 'png-resize-jpeg' ? pngProof : proofs[job],
    versions: { node: process.version, v8: process.versions.v8 },
    measurements,
    memory: {
      processPeakRssBytes: process.resourceUsage().maxRSS * 1024,
      cgroupMaxBytes,
      cgroupPeakBytes: Number(read('memory.peak')),
      guestSampleBytes: null,
      hostSampleBytes: null,
      managedRequiredBytes: null,
    },
    unavailable: {
      guestSampleBytes: 'No guest',
      hostSampleBytes: 'No inspector',
      managedRequiredBytes: 'No managed plan',
    },
  }
}

if (import.meta.main) {
  const [, , raw, dir, out] = process.argv
  assert(raw && dir && out)
  const base = readResult(JSON.parse(raw)).rows[0]
  assert(base)
  try {
    console.log(JSON.stringify(await trial(base, dir, out)))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const status = record(error) && error.code === 'WRONG' ? 'wrong' : 'failed'
    console.log(JSON.stringify({ ...base, status, reason, expected: false }))
  }
}
