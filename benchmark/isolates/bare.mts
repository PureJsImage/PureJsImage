import assert from 'node:assert/strict'
import { once } from 'node:events'
import { isUint8Array } from 'node:util/types'
import { constants, createContext, runInContext, SourceTextModule } from 'node:vm'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { type Job, jobs, library } from '../../examples/cloudflare-dynamic-worker/module.ts'

const globals = {
  thumbnail: {},
  page: { TextDecoder, CompressionStream, AbortController, AbortSignal, structuredClone },
  cite: { TextDecoder, CompressionStream },
  plane: { Blob, DecompressionStream },
  command: { TextDecoder, TextEncoder, AbortController, AbortSignal, CompressionStream },
}

async function execute(job: Job, code: string, input: Uint8Array, supplied?: object) {
  const context = supplied && createContext(constants.DONT_CONTEXTIFY)
  let file = input
  if (context) {
    for (const key of ['console', 'WebAssembly', 'Intl'])
      assert(Reflect.deleteProperty(context, key))
    Object.assign(context, supplied)
    // instanceof must see the reader's own Uint8Array.
    const bytes: unknown = runInContext(`new Uint8Array(${input.length})`, context)
    assert(isUint8Array(bytes))
    bytes.set(input)
    file = bytes
  }
  const module = new SourceTextModule(code, { context })
  await module.link(() => {
    throw Error('Bundle all imports before loading the module')
  })
  await module.evaluate()
  const exports: unknown = module.namespace
  assert(exports && typeof exports === 'object')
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
  const actual = await execute(job, code, input, globals[job])
  clearImmediate(marker)
  console.log(job, turn ? 'needed host work' : 'finished before setImmediate')
  if (job === 'thumbnail') assert(!turn)
  assert.deepEqual(actual, await execute(job, code, input))
  for (const missing of Object.keys(globals[job])) {
    const rest = { ...globals[job] }
    Reflect.deleteProperty(rest, missing)
    const attempt = execute(job, code, input, rest)
    if (job === 'command' && missing === 'CompressionStream') {
      assert.deepEqual(await attempt, [])
      continue
    }
    await assert.rejects(attempt, {
      name: missing === 'CompressionStream' && job === 'page' ? 'StepError' : 'ImageError',
      code: 'UNSUPPORTED_OPERATION',
      message: new RegExp(missing),
    })
  }
  parentPort?.postMessage(job)
}
