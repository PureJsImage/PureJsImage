import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

// One function runs one job. The import is part of the start phase, as in an application.
const {
  BENCHMARK_BUCKET: Bucket,
  BENCHMARK_JOB: job,
  BENCHMARK_INPUT: expected,
  BENCHMARK_WARMUP: warmup = '0',
  BENCHMARK_RUN: settings,
} = process.env
const started = performance.now()
const file = `./${job}.mjs`
const { run }: { run(bytes: Uint8Array): Promise<{ answer: unknown; pictures: Uint8Array[] }> } =
  await import(file)
const loadMs = performance.now() - started
// Run a small photo first, while Lambda still gives this function a full CPU.
if (Number(warmup)) {
  const small = new Uint8Array(await readFile(new URL('small.jpg', import.meta.url)))
  for (let i = 0; i < Number(warmup); i++) await run(small)
}
const warmupMs = performance.now() - started - loadMs
const client = new S3Client({})
const instance = randomUUID()
let calls = 0

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export async function handler(_event: unknown, { awsRequestId }: { awsRequestId: string }) {
  const call = ++calls
  const start = performance.now()
  const { Body } = await client.send(new GetObjectCommand({ Bucket, Key: `input/${job}` }))
  assert(Body)
  const bytes = await Body.transformToByteArray()
  const readMs = performance.now() - start
  assert.equal(hash(bytes), expected, 'Input changed')
  const cpu = process.cpuUsage()
  const before = performance.now()
  const { answer, pictures } = await run(bytes)
  const operationMs = performance.now() - before
  const { user, system } = process.cpuUsage(cpu)
  const write = performance.now()
  await Promise.all(
    pictures.map((Body, i) =>
      client.send(new PutObjectCommand({ Bucket, Key: `output/${awsRequestId}/${i}`, Body })),
    ),
  )
  return {
    settings,
    instance,
    call,
    answer,
    outputs: pictures.map((_, i) => `output/${awsRequestId}/${i}`),
    node: process.version,
    v8: process.versions.v8,
    loadMs,
    warmupMs,
    readMs,
    operationMs,
    cpuMs: (user + system) / 1000,
    writeMs: performance.now() - write,
    outputBytes: pictures.reduce((sum, { length }) => sum + length, 0),
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
  }
}
