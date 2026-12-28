import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { local, post } from '../../examples/cloudflare-dynamic-worker/local.ts'
import { library } from '../../examples/cloudflare-dynamic-worker/module.ts'
import { inputs } from './inputs.mts'
import { inspect, meter, port, stops } from './memory.mts'

type Job = keyof typeof inputs
const empty = "export function run(){return {answer:'ok'}}"
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const expected = new Map<Job, string>()
const picturesByJob = {
  thumbnail: 'b644bf9ddbc0aaf52de66fc948a63cc075d098e911c47037b1865cb662d3aa9d',
  page: '8dadd995fff3b208b741d06bca5231d2e3734dcfc67493ecaaf782dab71fa6c6',
  cite: '2e148cf6c7ed63309c75fa068a09924f9fa125b8df35cfe2ab8ef9652892f786',
}

function check(job: Job, body: string) {
  const value: unknown = JSON.parse(body)
  assert(
    value &&
      typeof value === 'object' &&
      'answer' in value &&
      'pictures' in value &&
      Array.isArray(value.pictures),
  )
  const { answer, pictures } = value
  if (job === 'empty') assert.equal(answer, 'ok')
  if (job === 'plane')
    assert.deepEqual(answer, { width: 2048, height: 2048, sum: 64.5 * 2048 ** 2 })
  if (job === 'cite') {
    assert.match(body, /"found":"yes"/)
    for (const text of ['23.4', '5.8 GHz', 'Power (dBm)'])
      assert(body.includes(`"text":"${text}"`), body.slice(0, 500))
  }
  if (job !== 'plane' && job !== 'empty') {
    assert.equal(pictures.length, 1)
    assert(typeof pictures[0] === 'string')
    const bytes = Buffer.from(pictures[0], 'base64')
    assert.equal(hash(bytes), picturesByJob[job])
  }
  const digest = hash(Buffer.from(body))
  if (!expected.has(job)) expected.set(job, digest)
  assert.equal(digest, expected.get(job))
}

async function measure(job: Job, text: string, binding: boolean, mode: 'load' | 'time' | 'memory') {
  const debug = mode === 'memory'
  const inspectorPort = debug ? await port() : 0
  const worker = await local(
    (debug && !binding ? stops : '') + text,
    binding,
    'trial',
    inspectorPort,
    debug ? stops : '',
  )
  try {
    const url = await worker.ready
    await (await worker.dispatchFetch(url)).text()
    const cpu = meter()
    // A one-byte file measures module loading alone. Use the same code for the real job.
    const code = binding
      ? `${debug ? stops : ''}export default async tools => (await tools.size())===1 ? {answer:'ok'} : tools.run()`
      : `import { run } from './image.js'
         export default async file => file.length===1 ? {answer:'ok'} : run(file)`
    async function execute(input: Job) {
      const before = cpu()
      const start = performance.now()
      const response = await post(worker, code, inputs[input])
      const body = await response.text()
      const wall = performance.now() - start
      const used = cpu() - before
      assert(response.ok, body.slice(0, 300))
      check(input, body)
      return [wall, used]
    }
    if (debug) {
      await execute('empty')
      const host = await inspect(inspectorPort, 'core:user:host')
      const agent = await inspect(inspectorPort, 'LOADER:trial')
      await execute(job)
      return [await host(), await agent()]
    }
    const input = mode === 'load' ? 'empty' : job
    const cold = await execute(input)
    const warm = await execute(input)
    return [...cold, ...warm]
  } finally {
    await worker.dispose()
  }
}

const jobs = ['empty', 'thumbnail', 'page', 'cite', 'plane'] as const
function middle(values: number[], digits = 0) {
  const sorted = values.toSorted((a, b) => a - b)
  const minimum = sorted.at(0),
    maximum = sorted.at(-1),
    median = sorted.at(Math.floor(values.length / 2))
  assert(minimum !== undefined && maximum !== undefined && median !== undefined)
  return `${median.toFixed(digits)} (${minimum.toFixed(digits)} to ${maximum.toFixed(digits)})`
}

const runs = 7
assert(!process.argv[2] || jobs.some((job) => job === process.argv[2]), `Choose ${jobs.join(', ')}`)
for (const job of jobs) {
  if (process.argv[2] && process.argv[2] !== job) continue
  const text = job === 'empty' ? empty : await library(job, true)
  console.log(job, inputs[job].length, hash(inputs[job]))
  const samples: { binding: boolean; load: number[]; time: number[]; memory: number[] }[] = []
  for (let i = 0; i < runs; i++) {
    for (const binding of i % 2 ? [true, false] : [false, true]) {
      if (binding && job === 'empty') continue
      const load = await measure(job, text, binding, 'load')
      const time = await measure(job, text, binding, 'time')
      const memory = await measure(job, text, binding, 'memory')
      samples.push({ binding, load, time, memory })
      console.log(JSON.stringify({ job, binding, i, load, time, memory }))
    }
  }

  for (const binding of [false, true]) {
    const rows = samples.filter((row) => row.binding === binding)
    if (!rows.length) continue
    const columns = ['load', 'time', 'memory'] as const
    const cells = columns.flatMap((key) =>
      (key === 'load' ? [0, 2] : key === 'time' ? [0, 2, 1, 3] : [0, 1]).map((index) =>
        middle(
          rows.map((row) => {
            const value = row[key][index]
            assert(value !== undefined && Number.isFinite(value))
            return value
          }),
          key === 'memory' ? 1 : 0,
        ),
      ),
    )
    console.log(`| ${job} | ${binding ? 'host' : 'agent'} | ${cells.join(' | ')} |`)
  }
}
