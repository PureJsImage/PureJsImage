// This adapter has its own Node process. Only the managed pass changes constructors.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { argumentsForCell, failure, rss, samples } from './adapter.mts'
import { hash } from './check.mts'
import { record } from './result.ts'

function watch(input: Uint8Array, measurements: Record<string, number>) {
  const seen = new WeakSet<ArrayBufferLike>([input.buffer])
  const buffers: WeakRef<ArrayBufferLike>[] = []
  let peak = 0,
    allocated = 0,
    samples = 0
  // Count backing stores once, including allocations through TypedArray species.
  for (const type of [
    Uint8Array,
    Uint8ClampedArray,
    Int8Array,
    Int16Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    Float32Array,
    Float64Array,
    ArrayBuffer,
  ]) {
    const proxy = new Proxy(type, {
      construct(target, args) {
        const result: object = Reflect.construct(target, args)
        const buffer = ArrayBuffer.isView(result) ? result.buffer : result
        if (
          (buffer instanceof ArrayBuffer || buffer instanceof SharedArrayBuffer) &&
          !seen.has(buffer)
        ) {
          seen.add(buffer)
          buffers.push(new WeakRef(buffer))
          allocated += buffer.byteLength
        }
        return result
      },
    })
    Reflect.set(globalThis, type.name, proxy)
    Object.defineProperty(type, Symbol.species, { value: proxy })
  }
  return async () => {
    // A WeakRef stays live through the current turn.
    await setImmediate()
    assert(global.gc)
    global.gc()
    let live = 0
    for (const ref of buffers) live += ref.deref()?.byteLength ?? 0
    peak = Math.max(peak, live)
    Object.assign(measurements, {
      managedSampleBytes: peak,
      trackedAllocatedBytes: allocated,
      forcedCollections: ++samples,
    })
  }
}

async function run() {
  const { file, bytes, job, debug, calls, inputMs } = argumentsForCell()
  const { measurements, checks, call, timing } = samples(job)
  const start = performance.now()
  const library: unknown = await import(pathToFileURL(file).href)
  assert(record(library))
  if (!debug) timing.loadMs = performance.now() - start
  measurements.inputMs = inputMs
  const png = job.startsWith('png-alpha')
  const drain = job.endsWith('-sink')
  const recipe = png
    ? { format: 'png', width: 384 }
    : { format: 'jpeg', quality: 80, width: job.startsWith('thumbnail') ? 800 : 512 }
  const memory: Record<string, number | null> = {}
  let sample: (() => Promise<void>) | undefined
  if (debug) {
    assert(
      typeof library.explainConvert === 'function' && typeof library.Uint8ArraySink === 'function',
    )
    const plan: unknown = await library.explainConvert(
      {
        size: bytes.length,
        async read(offset: number, length: number) {
          return bytes.subarray(offset, offset + length)
        },
      },
      recipe,
      {
        destination: drain ? 'sink' : 'collect',
        maxManagedBytes: 64 * 1024 * 1024,
      },
    )
    assert(record(plan) && record(plan.managedMemory), 'No managed plan')
    const { requiredBytes } = plan.managedMemory
    assert(typeof requiredBytes === 'number' && requiredBytes > 0, 'No managed reservation')
    memory.managedRequiredBytes = requiredBytes
    const prototype: unknown = library.Uint8ArraySink.prototype
    assert(record(prototype) && typeof prototype.write === 'function')
    const write = prototype.write
    sample = watch(bytes, measurements)
    prototype.write = async function (chunk: Uint8Array) {
      await write.call(this, chunk)
      await sample?.()
    }
  }
  let sinkHash = createHash('sha256')
  let sum = 2166136261,
    size = 0,
    closed = false
  const sink = {
    async write(chunk: Uint8Array) {
      size += chunk.length
      if (png) sinkHash.update(chunk)
      else for (const value of chunk) sum = Math.imul(sum ^ value, 16777619)
      await sample?.()
    },
    async close() {
      closed = true
    },
    async abort(error: unknown) {
      throw error
    },
  }
  const drained: string[] = []
  for (let i = 0; i < calls; i++) {
    let readBytes = 0,
      reads = 0
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        const part = bytes.subarray(offset, offset + length)
        readBytes += part.length
        if (sample && ++reads <= 16) await sample()
        return part
      },
    }
    size = 0
    if (png && drain && i) sinkHash = createHash('sha256')
    closed = false
    sum = 2166136261
    const before = performance.now()
    const cpu = process.cpuUsage()
    const inspect = job === 'inspect-large'
    const fn = inspect ? library.inspect : library.convert
    assert(typeof fn === 'function')
    const result: unknown = inspect
      ? await fn(source)
      : await fn(source, recipe, {
          ...(drain && { sink }),
          ...(debug && { maxManagedBytes: memory.managedRequiredBytes }),
        })
    const ms = performance.now() - before
    const used = process.cpuUsage(cpu)
    if (!debug) measurements.cpuMs = (measurements.cpuMs ?? 0) + (used.user + used.system) / 1000
    if (sample) await sample()
    assert(record(result))
    if (inspect) {
      assert(record(result.image))
      call(ms, {
        answer: { readBytes, value: [result.image.width, result.image.height] },
        pictures: [],
      })
    } else if (drain) {
      assert(closed && size === result.size)
      if (png) drained.push(sinkHash.digest('hex'))
      call(ms, {
        answer: { readBytes, value: png ? true : [size, sum >>> 0, closed] },
        pictures: [],
      })
      measurements.outputBytes = size
    } else {
      call(ms, {
        answer: job === 'thumbnail' ? 'image/jpeg' : { readBytes, value: png ? 'png' : 'jpeg' },
        pictures: [result.bytes],
      })
    }
    measurements.readBytes = readBytes
  }
  if (debug) timing.firstMs = null
  else memory.processPeakRssBytes = rss('self', 'VmHWM')
  if (drained.length) {
    sample = undefined
    assert(typeof library.convert === 'function')
    const reference: unknown = await library.convert(bytes, recipe)
    assert(record(reference) && reference.bytes instanceof Uint8Array)
    const expected = hash(reference.bytes)
    assert(
      drained.every((digest) => digest === expected),
      'Drained PNG differs from collection',
    )
    samples('png-alpha').call(0, {
      answer: { readBytes: bytes.length, value: 'png' },
      pictures: [reference.bytes],
    })
  }
  console.log(
    JSON.stringify({
      timing,
      memory,
      measurements,
      checks,
      versions: { node: process.version, v8: process.versions.v8 },
    }),
  )
}
await run().catch(failure)
