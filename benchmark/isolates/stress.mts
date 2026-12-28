import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { argumentsForCell, failure, rss } from './adapter.mts'
import { hash, stressChecks } from './check.mts'
import { record } from './result.ts'

async function nodeHost(file: string, measurements: Record<string, number>) {
  const start = performance.now()
  const module: unknown = await import(pathToFileURL(file).href)
  const loadMs = performance.now() - start
  assert(record(module) && typeof module.run === 'function')
  const run = module.run
  async function snapshot(label: string) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    globalThis.gc?.()
    const mem = process.memoryUsage()
    for (const key of ['heapUsed', 'external', 'arrayBuffers', 'rss'] as const)
      measurements[`${label}_${key}Bytes`] = mem[key]
    measurements[`${label}_resources`] = process.getActiveResourcesInfo().length
  }
  let pending = 0,
    peak = 0
  async function picture(input: Uint8Array, cancel = false) {
    const controller = new AbortController()
    const data = input.slice()
    const source = {
      size: data.length,
      async read(offset: number, length: number) {
        pending++
        peak = Math.max(peak, pending)
        await new Promise<void>((resolve) => setImmediate(resolve))
        pending--
        if (cancel) controller.abort()
        return data.subarray(offset, offset + length)
      },
    }
    const before = performance.now()
    const output: unknown = await run(source, controller.signal)
    const ms = performance.now() - before
    assert(output instanceof Uint8Array)
    return { output, ms }
  }
  return {
    picture,
    snapshot,
    loadMs,
    reset: () => {
      peak = 0
    },
    overlap: () => {
      assert.equal(pending, 0)
      return peak
    },
  }
}
async function stress() {
  const { file, bytes, inputMs, mode } = argumentsForCell()
  const checks: string[] = [],
    times: number[] = []
  const measurements: Record<string, number> = { inputMs }
  const agent =
    mode === 'agent'
      ? await (await import('./stress-agent.mts')).agent(file, measurements)
      : undefined
  const node = agent ? undefined : await nodeHost(file, measurements)
  const host = agent ?? node
  assert(host)
  const { picture, snapshot } = host
  try {
    function check({ output, ms }: { output: Uint8Array; ms: number }) {
      const digest = hash(output)
      if (digest !== stressChecks[checks.length])
        throw Object.assign(Error(`Wrong stress picture ${checks.length}`), { code: 'WRONG' })
      checks.push(digest)
      times.push(ms)
    }
    const first = await picture(bytes)
    check(first)
    const small = first.output
    await snapshot('first')
    for (let i = 1; i <= 50; i++) {
      if (i === 10) await assert.rejects(picture(small.subarray(0, 12)), { name: 'ImageError' })
      if (i === 30) {
        node?.reset()
        const [sibling] = await Promise.all([
          picture(small, false, 2),
          assert.rejects(picture(small, true, 2), { name: 'AbortError' }),
        ])
        measurements.cancelPendingReads = node?.overlap() ?? measurements.pendingReads2 ?? 0
        assert.equal(measurements.cancelPendingReads, 2)
        check(sibling)
        continue
      }
      check(await picture(i === 26 ? bytes : small))
      if (i === 26) await snapshot('large')
    }
    await snapshot('recovered')
    for (let i = 0; i < 100; i++) check(await picture(small))
    await snapshot('sequential')
    for (const n of [1, 2, 4]) {
      node?.reset()
      const group = Array.from({ length: n }, (_, i) => picture(i === 0 ? bytes : small, false, n))
      const [results] = await Promise.all([
        Promise.all(group),
        n === 4 ? agent?.refuse() : undefined,
      ])
      assert.equal(new Set(results.map((r) => r.output.buffer)).size, n)
      const peak = node?.overlap() ?? measurements[`pendingReads${n}`]
      assert.equal(peak, n)
      measurements[`pendingReads${n}`] = peak
      for (const result of results) check(result)
    }
    await snapshot('end')
    console.log(
      JSON.stringify({
        timing: { loadMs: node?.loadMs ?? null, firstMs: times[0], warmMs: times.slice(1) },
        memory: { processPeakRssBytes: agent ? agent.peak() : rss('self', 'VmHWM') },
        checks,
        measurements,
        instances: agent?.identities(),
        versions: agent?.versions ?? { node: process.version, v8: process.versions.v8 },
      }),
    )
  } finally {
    await agent?.dispose()
  }
}
await stress().catch(failure)
