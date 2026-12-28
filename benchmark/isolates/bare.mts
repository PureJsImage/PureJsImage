import assert from 'node:assert/strict'
import { once } from 'node:events'
import { isUint8Array } from 'node:util/types'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { type Job, jobs, library } from '../../examples/cloudflare-dynamic-worker/module.ts'
import { globals, load } from './hosts/context.ts'

async function execute(job: Job, module: Awaited<ReturnType<typeof load>>, supplied?: object) {
  const { exports, file } = module
  if (job === 'command') {
    assert('runCommand' in exports && typeof exports.runCommand === 'function')
    const pictures: Buffer[] = []
    const files = {
      stat: async (path: string) =>
        path === 'sample.pdf' ? { bytes: file.length, folder: false } : undefined,
      read: async () => file,
      list: async () => [],
      write: async (path: string, bytes: Uint8Array) => {
        assert.equal(path, 'page.png')
        pictures.push(Buffer.from(bytes))
      },
    }
    const answers = []
    for (const args of [['inspect'], ['text'], ['view', '--output', 'page.png']]) {
      const result: unknown = await exports.runCommand([...args, 'sample.pdf'], files)
      assert(result && typeof result === 'object' && 'exitCode' in result && 'stdout' in result)
      if (args[0] === 'view' && supplied && !('CompressionStream' in supplied)) {
        assert.equal(result.exitCode, 1)
        assert('stderr' in result && typeof result.stderr === 'string')
        assert.match(result.stderr, /UNSUPPORTED_OPERATION.*CompressionStream/)
        return []
      }
      assert.equal(result.exitCode, 0, JSON.stringify(result))
      assert(
        typeof result.stdout === 'string' &&
          'stderr' in result &&
          typeof result.stderr === 'string',
      )
      answers.push(result.stdout, result.stderr)
    }
    assert.match(String(answers[2]), /5\.8 GHz 23\.4/)
    assert.equal(pictures.length, 1)
    return [...answers, ...pictures]
  }
  assert('run' in exports && typeof exports.run === 'function')
  const result: unknown = await exports.run(file)
  assert(result && typeof result === 'object' && 'answer' in result && 'pictures' in result)
  const { answer, pictures } = result
  assert(Array.isArray(pictures))
  assert.equal(pictures.length, job === 'plane' ? 0 : 1)
  const json = JSON.stringify(answer)
  if (job === 'cite') assert.match(json, /"found":"yes"/)
  if (job === 'plane')
    assert.equal(json, JSON.stringify({ width: 2048, height: 2048, sum: 64.5 * 2048 ** 2 }))
  return [
    json,
    ...pictures.map((bytes: unknown) => {
      assert(isUint8Array(bytes) && bytes.length)
      return Buffer.from(bytes)
    }),
  ]
}

if (isMainThread) {
  const { inputs } = await import('./inputs.mts')
  async function check(job: Job) {
    const worker = new Worker(import.meta.filename, {
      resourceLimits: { maxOldGenerationSizeMb: 128 },
      workerData: {
        job,
        omissions: process.argv.includes('--omissions'),
        code: await library(job, true),
        input: job === 'command' ? inputs.page : inputs[job],
      },
    })
    const timeout = setTimeout(() => void worker.terminate(), 15000)
    try {
      let message: unknown
      worker.once('message', (value: unknown) => {
        message = value
      })
      const [exit] = await once(worker, 'exit')
      assert.equal(exit, 0, `${job} failed or timed out`)
      assert.equal(message, job)
      console.log(
        job,
        'matched Node with',
        Object.keys(globals[job]).join(', ') || 'ECMAScript only',
      )
    } finally {
      clearTimeout(timeout)
      await worker.terminate()
    }
  }
  await Promise.all([
    check('thumbnail').then(() => check('command')),
    check('page')
      .then(() => check('cite'))
      .then(() => check('plane')),
  ])
} else {
  const data: unknown = workerData
  assert(data && typeof data === 'object' && 'job' in data && 'input' in data && 'code' in data)
  const job = jobs.find((name) => name === data.job)
  const { input, code } = data
  assert(job && isUint8Array(input) && typeof code === 'string')
  let turn = false
  const marker = setImmediate(() => {
    turn = true
  })
  const actual = await execute(job, await load(code, input, globals[job]), globals[job])
  clearImmediate(marker)
  console.log(job, turn ? 'needed host work' : 'finished before setImmediate')
  if (job === 'thumbnail') assert(!turn)
  assert.deepEqual(actual, await execute(job, await load(code, input)))
  // Keep the short minimum-set test. The full sweep also removes optional globals one at a time.
  const sets: object[] = [globals[job]]
  if (job !== 'command' && 'omissions' in data && data.omissions === true)
    sets.push({ ...globals.command, ...globals.page, ...globals.plane })
  for (const supplied of sets) {
    for (const missing of Object.keys(supplied)) {
      const rest = { ...supplied }
      Reflect.deleteProperty(rest, missing)
      let stage = 'import'
      const attempt: ReturnType<typeof execute> = load(code, input, rest).then((module) => {
        stage = 'call'
        return execute(job, module, rest)
      })
      if (!(missing in globals[job])) {
        assert.deepEqual(await attempt, actual)
        continue
      }
      if (job === 'command' && missing === 'CompressionStream') {
        assert.deepEqual(await attempt, [])
        continue
      }
      await assert.rejects(attempt, {
        name: missing === 'CompressionStream' && job === 'page' ? 'StepError' : 'ImageError',
        code: 'UNSUPPORTED_OPERATION',
        message: new RegExp(missing),
      })
      console.log(job, 'without', missing, 'failed at', stage)
      // The metadata reader in the page bundle still creates its decoder at import.
      if (job !== 'page' || missing !== 'TextDecoder') assert.equal(stage, 'call')
    }
  }
  parentPort?.postMessage(job)
}
