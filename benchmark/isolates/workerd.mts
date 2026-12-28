import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { local, post } from '../../examples/cloudflare-dynamic-worker/local.ts'
import { Miniflare } from '../../examples/cloudflare-dynamic-worker/node_modules/miniflare/dist/src/index.js'
import { argumentsForCell, failure, rss, samples } from './adapter.mts'
import { inspect, meter, port, stops } from './memory.mts'
import { record } from './result.ts'

const requireExample = createRequire(
  new URL('../../examples/cloudflare-dynamic-worker/package.json', import.meta.url),
)
const directHost = `import {run} from './image.js'
export default {async fetch(request){
 if(request.method!=='POST')return new Response('ready')
 const {answer,pictures}=await run(new Uint8Array(await request.arrayBuffer()))
 return Response.json({answer,pictures:pictures.map(bytes=>{
   let s=''
   for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192))
   return btoa(s)
 })})
}}`
function directWorker(text: string, inspectorPort: number) {
  const worker: Awaited<ReturnType<typeof local>> = new Miniflare({
    cf: false,
    telemetry: { enabled: false },
    ...(inspectorPort && { inspectorPort }),
    workers: [
      {
        config: {
          name: 'host',
          compatibilityDate: '2026-12-08',
          env: {},
          manifest: {
            mainModule: 'host.js',
            modules: {
              'host.js': { type: 'esm', contents: directHost },
              'image.js': { type: 'esm', contents: text },
            },
          },
        },
      },
    ],
  })
  return worker
}
export function counters() {
  if (process.platform !== 'linux') return {}
  try {
    const pid = execFileSync('ps', ['-o', 'pid=,comm=', '--ppid', String(process.pid)], {
      encoding: 'utf8',
    }).match(/(\d+)\s+workerd\b/)?.[1]
    return { pid, cpu: meter() }
  } catch {
    return {}
  }
}
export function version(name: string) {
  const pkg: unknown = requireExample(`${name}/package.json`)
  assert(record(pkg) && typeof pkg.version === 'string')
  return pkg.version
}
async function run() {
  const { mode, job, file, bytes, calls, debug, inputMs } = argumentsForCell()
  const direct = mode === 'direct',
    bound = mode === 'binding'
  const { call, timing, measurements, checks } = samples(job)
  const text = (debug && !bound ? stops : '') + readFileSync(file, 'utf8')
  const socket = debug ? await port() : 0
  const worker = direct
    ? directWorker(text, socket)
    : await local(text, bound, 'trial', socket, debug ? stops : '')
  try {
    await (await worker.dispatchFetch(await worker.ready)).text()
    const { pid, cpu } = counters()
    const code = bound
      ? `${debug ? stops : ''}export default async tools => (await tools.size())===1 ? {answer:'ok',pictures:[]} : tools.run()`
      : "import {run} from './image.js'; export default async file=>file.length===1 ? {answer:'ok',pictures:[]} : run(file)"
    async function invoke(input: Uint8Array, prime = false) {
      const tick = cpu?.()
      const start = performance.now()
      const response = direct
        ? await worker.dispatchFetch('http://host/', { method: 'POST', body: input })
        : await post(worker, code, input)
      const body = await response.text()
      const ms = performance.now() - start
      if (cpu && tick !== undefined) measurements.cpuMs = (measurements.cpuMs ?? 0) + cpu() - tick
      if (!response.ok)
        throw Object.assign(Error(`Worker returned HTTP ${response.status}`), {
          code: response.status === 413 ? 'LIMIT_EXCEEDED' : 'FAILED',
        })
      const value: unknown = JSON.parse(body)
      if (prime) {
        assert.deepEqual(value, { answer: 'ok', pictures: [] })
        return
      }
      assert(record(value) && Array.isArray(value.pictures))
      measurements.responseBytes = Buffer.byteLength(body)
      call(ms, {
        answer: value.answer,
        pictures: value.pictures.map((p: unknown) => {
          assert(typeof p === 'string')
          return Buffer.from(p, 'base64')
        }),
      })
    }
    const memory: Record<string, number | null> = {}
    if (debug) {
      if (!direct) await invoke(Uint8Array.of(0), true)
      const endpoints = (side: string) => (before: number, after: number) => {
        measurements[`${side}BeforeBytes`] = before
        measurements[`${side}AfterBytes`] = after
      }
      const host = await inspect(socket, 'core:user:host', endpoints('host'))
      const guest = direct ? null : await inspect(socket, 'LOADER:trial', endpoints('guest'))
      await invoke(bytes)
      memory.hostSampleBytes = Math.round((await host()) * 1e6)
      if (guest) memory.guestSampleBytes = Math.round((await guest()) * 1e6)
      timing.firstMs = null
      delete measurements.cpuMs
    } else {
      measurements.inputMs = inputMs
      const idle = pid && rss(pid, 'VmRSS')
      if (idle) measurements.idleRssBytes = idle
      for (let i = 0; i < calls; i++) await invoke(bytes)
      const after = pid && rss(pid, 'VmRSS')
      if (after) measurements.afterRssBytes = after
      if (pid) memory.processPeakRssBytes = rss(pid, 'VmHWM')
    }
    const versions = {
      miniflare: version('miniflare'),
      workerd: version('workerd'),
      node: process.version,
    }
    console.log(JSON.stringify({ timing, memory, measurements, versions, checks }))
  } finally {
    await worker.dispose()
  }
}
if (import.meta.main) await run().catch(failure)
