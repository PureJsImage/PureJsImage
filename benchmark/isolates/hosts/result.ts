import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { isUint8Array } from 'node:util/types'
import { PNG } from 'pngjs'
import type { globals } from './context.ts'

export type Job = Exclude<keyof typeof globals, 'command'>

export interface Trial {
  job: Job
  calls: number
  pass: 'time' | 'memory'
  code: string
  input: Uint8Array
}

export function digest(job: Job, result: unknown) {
  assert(result && typeof result === 'object' && 'answer' in result)
  const pictures: unknown = 'pictures' in result ? result.pictures : []
  assert(Array.isArray(pictures))
  const hash = createHash('sha256').update(JSON.stringify(result.answer))
  if (job === 'plane' || job === 'empty') assert.equal(pictures.length, 0)
  else {
    assert.equal(pictures.length, 1)
    const picture: unknown = pictures[0]
    assert(isUint8Array(picture) && picture.length)
    if (job === 'thumbnail') hash.update(picture)
    else {
      const { width, height, data } = PNG.sync.read(Buffer.from(picture))
      hash.update(`${width}x${height}:`).update(data)
    }
  }
  return hash.digest('hex')
}

export function failure(error: unknown) {
  const problem = error && typeof error === 'object' ? error : {}
  const code = 'code' in problem && typeof problem.code === 'string' ? problem.code : 'FAILED'
  const message = 'message' in problem ? String(problem.message) : String(error)
  const details =
    'details' in problem && problem.details && typeof problem.details === 'object'
      ? problem.details
      : undefined
  const missing =
    details && 'missing' in details && typeof details.missing === 'string'
      ? details.missing
      : message.match(
          /\b(TextDecoder|TextEncoder|CompressionStream|DecompressionStream|Blob|AbortController|AbortSignal|structuredClone)\b/u,
        )?.[1]
  return {
    error: {
      code,
      message,
      ...('name' in problem && typeof problem.name === 'string' && { name: problem.name }),
      ...(details && { details }),
      ...(missing && code === 'UNSUPPORTED_OPERATION' && { missing }),
    },
  }
}

export function timing(loadMs: number, times: number[]) {
  const [firstMs, ...warmMs] = times
  assert(firstMs !== undefined)
  return { loadMs, firstMs, warmMs }
}

// The clock stops before validation. Process RSS includes validation and the Node host.
export async function measure(
  trial: Trial,
  start: number,
  run: () => Promise<unknown>,
  sample?: () => number,
) {
  const loadMs = performance.now() - start
  const times: number[] = []
  const checks: string[] = []
  let guestSampleBytes: number | null = null
  for (let i = 0; i < trial.calls; i++) {
    const before = performance.now()
    const value = await run()
    times.push(performance.now() - before)
    if (trial.pass === 'memory' && sample)
      guestSampleBytes = Math.max(guestSampleBytes ?? 0, sample())
    checks.push(digest(trial.job, value))
  }
  return {
    timing: timing(loadMs, times),
    memory: { processPeakRssBytes: process.resourceUsage().maxRSS * 1024, guestSampleBytes },
    checks,
    versions: { node: process.versions.node, v8: process.versions.v8 },
  }
}
