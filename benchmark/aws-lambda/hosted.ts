import assert from 'node:assert/strict'
import { type ExecFileSyncOptions, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { setTimeout } from 'node:timers/promises'
import {
  InvokeCommand,
  LambdaClient,
  ListFunctionsCommand,
  LogType,
  UpdateFunctionConfigurationCommand,
  waitUntilFunctionUpdatedV2,
} from '@aws-sdk/client-lambda'
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  PutPublicAccessBlockCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { ZipArchive } from 'archiver'
import { problem } from '../isolates/cell.mts'
import { type Result, type Row, readResult, record, schema } from '../isolates/result.ts'
import { digest, type HostedJob, isJob, jobs, stage, warmupOf } from './hosted-jobs.ts'
import {
  type Build,
  builds,
  type FunctionSize,
  failureOf,
  functionName,
  readReport,
  sizes,
} from './hosted-plan.ts'

const region = 'us-east-1'
const lambda = new LambdaClient({ region })
const s3 = new S3Client({ region })
const root = join(import.meta.dirname, '../..')

/** The files of one build, without the sources and the package that a bundle already holds. */
async function zipped(app: string, build: Build) {
  const files = new ZipArchive({ zlib: { level: 9 } })
  files.glob('**/*', {
    cwd: app,
    ignore: ['source/**', ...(build === 'bundled' ? ['node_modules/**'] : [])],
  })
  const [bytes] = await Promise.all([buffer(files), files.finalize()])
  return bytes
}
type Staged = Awaited<ReturnType<typeof stage>> & { zip: Uint8Array }

function stack(command: 'deploy' | 'destroy', id: string) {
  const out = mkdtempSync(join(tmpdir(), 'cdk-'))
  const options: ExecFileSyncOptions = {
    cwd: out,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      AWS_REGION: region,
      CDK_DISABLE_CLI_TELEMETRY: 'true',
      CDK_OUTDIR: out,
      BENCHMARK_ID: id,
      BENCHMARK_BUCKET: id,
    },
  }
  try {
    // Make the template first, so that no shell has to read these paths.
    execFileSync(process.execPath, [join(import.meta.dirname, 'hosted-stack.ts')], options)
    execFileSync(
      join(root, 'node_modules/.bin/cdk'),
      [
        command,
        id,
        '--app',
        out,
        '--no-notices',
        '--no-version-reporting',
        ...(command === 'deploy'
          ? ['--require-approval', 'never', '--method', 'direct', '--progress', 'events']
          : ['--force']),
      ],
      options,
    )
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

/** Delete the functions, the role, the logs and the bucket of one run. */
async function cleanup(id: string) {
  try {
    stack('destroy', id)
  } finally {
    for (;;) {
      const { Contents = [] } = await s3.send(new ListObjectsV2Command({ Bucket: id }))
      if (!Contents.length) break
      const Objects = Contents.map(({ Key }) => ({ Key }))
      await s3.send(new DeleteObjectsCommand({ Bucket: id, Delete: { Objects } }))
    }
    await s3.send(new DeleteBucketCommand({ Bucket: id }))
  }
  const { Functions = [] } = await lambda.send(new ListFunctionsCommand({ MaxItems: 50 }))
  assert(!Functions.some(({ FunctionName }) => FunctionName?.startsWith(id)), 'Functions are left')
  console.error(`Deleted everything of ${id}`)
}

async function invoke(name: string) {
  const answer = await lambda.send(new InvokeCommand({ FunctionName: name, LogType: LogType.Tail }))
  const report = readReport(Buffer.from(answer.LogResult ?? '', 'base64').toString())
  const text = new TextDecoder().decode(answer.Payload)
  if (answer.FunctionError) return { report, failure: failureOf(text) }
  const value: unknown = JSON.parse(text)
  assert(record(value) && report)
  return { report, value }
}

const named = (phase: string, key: string) => phase + key.charAt(0).toUpperCase() + key.slice(1)
const median = (values: number[]) =>
  number(values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)])
function number(value: unknown) {
  assert(typeof value === 'number')
  return value
}

const warmCalls = 5
const oldSettings = 'An environment with older settings answered'
const warmKeys = ['durationMs', 'billedMs', 'readMs', 'operationMs', 'cpuMs', 'writeMs'] as const

/** One first call and several warm calls in a new environment. All of them have to reuse it. */
async function cell(
  id: string,
  base: Row,
  job: HostedJob,
  name: string,
  expected: string,
): Promise<Row> {
  const settings = randomUUID()
  await lambda.send(
    new UpdateFunctionConfigurationCommand({
      FunctionName: name,
      Environment: {
        Variables: {
          BENCHMARK_BUCKET: id,
          BENCHMARK_JOB: job,
          BENCHMARK_INPUT: base.input.sha256,
          BENCHMARK_WARMUP: String(warmupOf(job)),
          BENCHMARK_RUN: settings,
        },
      },
    }),
  )
  await waitUntilFunctionUpdatedV2(
    { client: lambda, maxWaitTime: 120, minDelay: 1, maxDelay: 2 },
    { FunctionName: name },
  )
  const measurements: Record<string, number> = {}
  const times: number[] = []
  const warm: Record<string, number>[] = []
  let instance: unknown
  let last: Record<string, unknown> = {}
  for (let call = 1; call <= 1 + warmCalls; call++) {
    let answer = await invoke(name)
    // For a moment Lambda can still answer from an environment with the settings of the last job.
    for (let i = 0; answer.value && answer.value.settings !== settings; i++) {
      if (i === 15) return problem({ ...base, measurements }, 'untested', oldSettings)
      await setTimeout(2000)
      answer = await invoke(name)
    }
    const { report, failure, value } = answer
    if (!value) {
      const { status, reason } = failure ?? failureOf('')
      return problem({ ...base, measurements }, status, `Call ${call}: ${reason}`)
    }
    const { memoryMB, maxMemoryMB, ...sample }: Record<string, number> = { ...report }
    for (const key of ['readMs', 'operationMs', 'cpuMs', 'writeMs', 'outputBytes', 'peakRssBytes'])
      sample[key] = number(value[key])
    times.push(number(value.operationMs))
    if (call === 1) {
      instance = value.instance
      for (const [key, amount] of Object.entries(sample)) measurements[named('first', key)] = amount
    } else warm.push(sample)
    // Lambda reports the highest use of the environment so far.
    measurements.maxMemoryBytes = number(maxMemoryMB) * 2 ** 20
    measurements.memorySizeBytes = number(memoryMB) * 2 ** 20
    if (value.instance !== instance || value.call !== call)
      return problem({ ...base, measurements }, 'untested', `Call ${call} got a new environment`)
    assert(Array.isArray(value.outputs))
    const pictures = await Promise.all(
      value.outputs.map(async (Key: unknown) => {
        assert(typeof Key === 'string')
        const { Body } = await s3.send(new GetObjectCommand({ Bucket: id, Key }))
        return Body?.transformToByteArray()
      }),
    )
    if (digest({ answer: value.answer, pictures }) !== expected)
      return problem({ ...base, measurements }, 'wrong', `Wrong ${job} output`)
    last = value
  }
  for (const key of warmKeys)
    measurements[named('warm', key)] = median(warm.map((sample) => number(sample[key])))
  measurements.warmupMs = number(last.warmupMs)
  const [firstMs = null, ...warmMs] = times
  return {
    ...base,
    status: 'ok',
    reason: null,
    timing: { loadMs: number(last.loadMs), firstMs, warmMs },
    check: { kind: 'same as the local run', digest: expected },
    versions: { node: String(last.node), v8: String(last.v8) },
    measurements,
    memory: {
      processPeakRssBytes: number(last.peakRssBytes),
      guestSampleBytes: null,
      hostSampleBytes: null,
      managedRequiredBytes: null,
      cgroupPeakBytes: null,
    },
    unavailable: {
      guestSampleBytes: 'No guest',
      hostSampleBytes: 'No inspector',
      managedRequiredBytes: 'No managed plan',
      cgroupPeakBytes: 'See maxMemoryBytes',
    },
  }
}

async function measure(
  id: string,
  staged: Record<Build, Staged>,
  trials: number,
  out: string,
  names: readonly HostedJob[],
) {
  const result: Result = {
    schema,
    label: `AWS Lambda in ${region}`,
    configuration: {
      region,
      runtime: 'nodejs24.x',
      created: new Date().toISOString(),
      trials,
      planned: trials * sizes.length * names.length * builds.length,
      ...Object.fromEntries(
        builds.flatMap((build) => [
          [`${build}Sha256`, staged[build].sha256],
          [`${build}ZipBytes`, staged[build].zip.length],
        ]),
      ),
    },
    rows: [],
  }
  const run = async (size: FunctionSize, build: Build) => {
    for (let trial = 1; trial <= trials; trial++)
      for (const { job, expected, input, bundle } of staged[build].staged) {
        const base: Row = {
          job,
          mode: size.architecture === 'arm64' ? 'lambda-arm64' : 'lambda',
          location: 'deployed',
          pass: 'time',
          trial,
          api: jobs[job].module,
          destination: 'collect',
          input,
          bundle,
          settings: {
            calls: 1 + warmCalls,
            limitMB: size.memoryMB,
            build,
            sha256: staged[build].sha256,
          },
          status: 'untested',
          expected: true,
          reason: 'Pending',
          timing: null,
          memory: null,
          unavailable: {},
        }
        const row =
          expected instanceof Error
            ? problem(base, 'skipped', `This version cannot run it: ${expected.message}`)
            : await cell(id, base, job, functionName(id, build, size), expected)
        result.rows.push(row)
        console.error(trial, row.mode, size.memoryMB, job, build, row.status, row.reason ?? '')
        if (!row.expected) process.exitCode = 1
        writeFileSync(join(out, 'result.json'), JSON.stringify(readResult(result)))
      }
  }
  // Each function has its own machine, so several can run at the same time. New accounts allow ten.
  const waiting = sizes.flatMap((size) => builds.map((build) => ({ size, build })))
  await Promise.all(
    Array.from({ length: 9 }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift())
        await run(next.size, next.build)
    }),
  )
  const seconds = result.rows.reduce(
    (sum, { settings, measurements: m = {} }) =>
      sum +
      ((((m.firstBilledMs ?? 0) + warmCalls * (m.warmBilledMs ?? 0)) / 1000) *
        Number(settings?.limitMB)) /
        1024,
    0,
  )
  console.error(`${result.rows.length} rows, ${seconds.toFixed(0)} GB-seconds billed`)
}

const [, , first = '', candidate = '', out = '', count = '3', only = ''] = process.argv
if (first === '--cleanup') await cleanup(candidate)
else {
  const trials = Number(count)
  const names = (only ? only.split(',') : Object.keys(jobs)).filter(isJob)
  assert(
    first.endsWith('.tgz') &&
      candidate.endsWith('.tgz') &&
      out &&
      names.length &&
      Number.isSafeInteger(trials) &&
      trials > 0 &&
      trials <= 10,
    'node benchmark/aws-lambda/hosted.ts BASELINE.tgz CANDIDATE.tgz NEW_DIRECTORY [TRIALS] [JOB,JOB]',
  )
  mkdirSync(out)
  const work = mkdtempSync(join(tmpdir(), 'lambda-'))
  const id = `pji-lambda-bench-${randomUUID().slice(0, 8)}`
  try {
    const prepare = async (build: Build, archive: string) => {
      const app = join(work, build)
      const prepared = await stage(build, archive, names, app)
      return { ...prepared, zip: await zipped(app, build) }
    }
    const staged = {
      baseline: await prepare('baseline', first),
      candidate: await prepare('candidate', candidate),
      bundled: await prepare('bundled', candidate),
    }
    for (const build of builds) console.error(build, 'zip bytes', staged[build].zip.length)
    console.error(`If this stops early, run: node benchmark/aws-lambda/hosted.ts --cleanup ${id}`)
    await s3.send(new CreateBucketCommand({ Bucket: id }))
    try {
      await s3.send(
        new PutPublicAccessBlockCommand({
          Bucket: id,
          PublicAccessBlockConfiguration: {
            BlockPublicAcls: true,
            BlockPublicPolicy: true,
            IgnorePublicAcls: true,
            RestrictPublicBuckets: true,
          },
        }),
      )
      const files: [string, Uint8Array][] = [
        ...builds.map((build): [string, Uint8Array] => [`code/${build}.zip`, staged[build].zip]),
        ...staged.candidate.staged.map(({ job, bytes }): [string, Uint8Array] => [
          `input/${job}`,
          bytes,
        ]),
      ]
      for (const [Key, Body] of files)
        await s3.send(new PutObjectCommand({ Bucket: id, Key, Body }))
      stack('deploy', id)
      await measure(id, staged, trials, out, names)
    } finally {
      await cleanup(id)
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
