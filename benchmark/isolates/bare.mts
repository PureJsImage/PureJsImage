import assert from 'node:assert/strict'
import { once } from 'node:events'
import { isUint8Array } from 'node:util/types'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { type Job, jobs, library } from '../../examples/cloudflare-dynamic-worker/module.ts'
import { globals, load } from './hosts/context.ts'

// Deflate encoders can produce different PNG bytes for the same pixels.
function pixels(bytes: Uint8Array) {
  const { width, height, data } = PNG.sync.read(Buffer.from(bytes))
  return Buffer.concat([Buffer.from(`${width}x${height}:`), data])
}

async function execute(job: Job, module: Awaited<ReturnType<typeof load>>) {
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
  if (job === 'cite' || job === 'cite-pdf') assert.match(json, /"found":"yes"/)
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

// A complete import must keep its compression loaders after tree shaking.
async function checkPng() {
  const { outputFiles, metafile } = await build({
    stdin: { contents: "export { convert } from 'purejsimage/convert'", resolveDir: process.cwd() },
    platform: 'browser',
    format: 'esm',
    target: 'es2024',
    tsconfigRaw: {},
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
  })
  const code = outputFiles[0]?.text
  assert(code && metafile.inputs['dist/convert/index.js'])
  const png = new PNG({ width: 8, height: 6 })
  png.data.fill(255)
  const { file, exports } = await load(code, PNG.sync.write(png), {})
  assert('convert' in exports && typeof exports.convert === 'function')
  const recipe = { format: 'png', width: 4 }
  const result: unknown = await exports.convert(file, recipe)
  assert(result && typeof result === 'object' && 'bytes' in result && isUint8Array(result.bytes))
  const chunks: Buffer[] = []
  let closed = false
  const sink = {
    async write(bytes: Uint8Array) {
      chunks.push(Buffer.from(bytes))
    },
    async close() {
      closed = true
    },
    async abort(reason: unknown) {
      throw reason
    },
  }
  await exports.convert(file, recipe, { sink })
  assert(closed)
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(result.bytes))
  const image = PNG.sync.read(Buffer.concat(chunks))
  assert.deepEqual([image.width, image.height], [4, 3])
  assert(image.data.every((byte) => byte === 255))
  console.log('PNG conversion matched a sink with ECMAScript only')
}

const requiredGlobals = (job: Job) => globals[job === 'cite-pdf' ? 'cite' : job]

if (isMainThread) {
  const { inputs } = await import('./inputs.mts')
  await checkPng()
  async function check(job: Job) {
    const worker = new Worker(import.meta.filename, {
      resourceLimits: { maxOldGenerationSizeMb: 128 },
      workerData: {
        job,
        omissions: process.argv.includes('--omissions'),
        code: await library(job, true),
        input: job === 'command' || job === 'cite-pdf' ? inputs.page : inputs[job],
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
        Object.keys(requiredGlobals(job)).join(', ') || 'ECMAScript only',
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
      .then(() => check('cite-pdf'))
      .then(() => check('plane')),
  ])
} else {
  const data: unknown = workerData
  assert(data && typeof data === 'object' && 'job' in data && 'input' in data && 'code' in data)
  const job = jobs.find((name) => name === data.job)
  const { input, code } = data
  assert(job && isUint8Array(input) && typeof code === 'string')
  const required = requiredGlobals(job)
  let turn = false
  const marker = setImmediate(() => {
    turn = true
  })
  const actual = await execute(job, await load(code, input, required))
  clearImmediate(marker)
  console.log(job, turn ? 'needed host work' : 'finished before setImmediate')
  if (job === 'thumbnail') assert(!turn)
  const platform = await execute(job, await load(code, input))
  if (job === 'thumbnail' || job === 'plane') assert.deepEqual(actual, platform)
  else {
    const decoded = (value: string | Buffer) => (typeof value === 'string' ? value : pixels(value))
    assert.deepEqual(actual.map(decoded), platform.map(decoded))
    // Keep checking encoded bytes whenever the host supplies the same compressor.
    const web = { ...globals.command, structuredClone, CompressionStream }
    assert.deepEqual(await execute(job, await load(code, input, web)), platform)
  }
  // Keep the short minimum-set test. The full sweep also removes optional globals one at a time.
  const sets: object[] = [required]
  if (job !== 'command' && 'omissions' in data && data.omissions === true)
    sets.push({ ...globals.command, CompressionStream, structuredClone, Blob, DecompressionStream })
  for (const supplied of sets) {
    for (const missing of Object.keys(supplied)) {
      const rest = { ...supplied }
      Reflect.deleteProperty(rest, missing)
      let stage = 'import'
      const attempt: ReturnType<typeof execute> = load(code, input, rest).then((module) => {
        stage = 'call'
        return execute(job, module)
      })
      if (!(missing in required)) {
        assert.deepEqual(await attempt, missing === 'CompressionStream' ? actual : platform)
        continue
      }
      await assert.rejects(attempt, (error: unknown) => {
        assert(error && typeof error === 'object')
        assert.equal(Reflect.get(error, 'name'), 'ImageError')
        assert.equal(Reflect.get(error, 'code'), 'UNSUPPORTED_OPERATION')
        const details: unknown = Reflect.get(error, 'details')
        assert(details && typeof details === 'object' && 'missing' in details)
        assert.equal(details.missing, missing)
        assert.match(String(error), new RegExp(missing))
        return true
      })
      console.log(job, 'without', missing, 'failed at', stage)
      assert.equal(stage, 'call')
    }
  }
  parentPort?.postMessage(job)
}
