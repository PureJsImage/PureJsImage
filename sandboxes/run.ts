import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { isUint8Array } from 'node:util/types'
import { type Row, readResult, record, schema } from '../benchmark/isolates/result.ts'

const file = (name: string) => new URL(name, import.meta.url)
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export function thumbnailDigest(result: unknown) {
  assert(record(result) && result.answer === 'image/jpeg')
  assert(Array.isArray(result.pictures) && result.pictures.length === 1)
  const output: unknown = result.pictures[0]
  assert(isUint8Array(output) && output.length)
  const digest = createHash('sha256')
    .update(JSON.stringify(result.answer))
    .update(output)
    .digest('hex')
  return { digest, output }
}

async function run(base: Row): Promise<Row> {
  const input = readFileSync(file('geyser.jpg'))
  const path = file('thumbnail.mjs')
  assert.equal(hash(readFileSync(file('package.tgz'))), base.settings?.sha256, 'Package changed')
  assert.equal(hash(input), base.input.sha256, 'Input changed')
  assert.equal(hash(readFileSync(path)), base.bundle?.sha256, 'Job changed')
  assert.equal(
    hash(readFileSync(new URL(import.meta.url))),
    base.settings?.runnerSha256,
    'Runner changed',
  )
  const start = performance.now()
  const module: unknown = await import(path.href)
  assert(record(module) && typeof module.run === 'function')
  const before = performance.now()
  const result: unknown = await module.run(input)
  const firstMs = performance.now() - before
  const { output, digest } = thumbnailDigest(result)
  assert.equal(digest, base.check?.digest, 'Wrong thumbnail')
  writeFileSync(file('thumbnail.jpg'), output)
  return {
    ...base,
    status: 'ok',
    reason: null,
    expected: true,
    timing: { loadMs: before - start, firstMs, warmMs: [] },
    memory: {
      processPeakRssBytes: process.resourceUsage().maxRSS * 1024,
      cgroupPeakBytes: null,
      hostSampleBytes: null,
      guestSampleBytes: null,
      managedRequiredBytes: null,
    },
    measurements: { outputBytes: output.length },
    versions: { node: process.version, v8: process.versions.v8 },
    unavailable: {
      cgroupPeakBytes: 'Record sandbox memory separately',
      hostSampleBytes: 'No inspector',
      guestSampleBytes: 'No guest isolate',
      managedRequiredBytes: 'No managed plan',
    },
  }
}

if (import.meta.main) {
  const base = readResult(JSON.parse(readFileSync(file('expected.json'), 'utf8'))).rows[0]
  assert(base && base.job === 'thumbnail')
  const mode = process.argv[2] ?? 'offline'
  assert(mode === 'offline' || mode === 'e2b' || mode === 'vercel')
  base.mode = mode
  base.location = mode === 'offline' ? 'local' : 'deployed'
  const row = await run(base).catch((error: unknown): Row => {
    process.exitCode = 1
    return {
      ...base,
      status: record(error) && error.code === 'ERR_ASSERTION' ? 'wrong' : 'failed',
      expected: false,
      reason: error instanceof Error ? error.message : String(error),
    }
  })
  console.log(JSON.stringify(readResult({ schema, rows: [row] })))
}
