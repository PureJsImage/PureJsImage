import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

// One function runs one job. The import is part of the init phase, as in an application.
const { BENCHMARK_BUCKET: Bucket, BENCHMARK_JOB: job, BENCHMARK_INPUT: expected } = process.env
const started = performance.now()
const file = `./${job}.mjs`
const { run }: { run(bytes: Uint8Array): Promise<{ answer: unknown; pictures: Uint8Array[] }> } =
  await import(file)
const loadMs = performance.now() - started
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
  const [picture] = pictures
  assert(picture && pictures.length === 1)
  const key = `output/${awsRequestId}`
  const write = performance.now()
  await client.send(new PutObjectCommand({ Bucket, Key: key, Body: picture }))
  return {
    instance,
    call,
    answer,
    key,
    node: process.version,
    v8: process.versions.v8,
    loadMs,
    readMs,
    operationMs,
    cpuMs: (user + system) / 1000,
    writeMs: performance.now() - write,
    outputBytes: picture.length,
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
  }
}
