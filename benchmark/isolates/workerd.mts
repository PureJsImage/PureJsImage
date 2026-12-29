import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { local, post } from '../../examples/cloudflare-dynamic-worker/local.ts'
import { Miniflare } from '../../examples/cloudflare-dynamic-worker/node_modules/miniflare/dist/src/index.js'
import { argumentsForCell, failure, rss, samples } from './adapter.mts'
import { hash, type Job, verify } from './check.mts'
import { inputs } from './inputs.mts'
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
function directWorker(text: string, inspectorPort = 0, agent = '') {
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
              'host.js': {
                type: 'esm',
                contents: agent
                  ? directHost.replace("{run} from './image.js'", "run from './agent.js'")
                  : directHost,
              },
              ...(agent && { 'agent.js': { type: 'esm', contents: agent } }),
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
// The host reads the whole upload before the job starts, so the guest can take the time
// around the job. A Worker's clock may stand still during CPU work. It is right again after
// a timer. A second worker leaves the code and size of the timed requests unchanged.
async function split(mode: string, job: Job, text: string, input: Uint8Array) {
  const start = performance.now()
  const bound = mode === 'binding'
  const code = `${bound ? '' : "import {run} from './image.js'\n"}export default async input => {
  const from = Date.now()
  const {answer, pictures} = await ${bound ? 'input.run()' : 'run(input)'}
  await new Promise(resolve => setTimeout(resolve, 0))
  return {answer: {answer, from, to: Date.now()}, pictures}
}`
  const direct = mode === 'direct'
  const worker = direct ? directWorker(text, 0, code) : await local(text, bound, 'split')
  try {
    await (await worker.dispatchFetch(await worker.ready)).text()
    async function invoke() {
      const sent = performance.now()
      const response = direct
        ? await worker.dispatchFetch('http://host/', { method: 'POST', body: input })
        : await post(worker, code, input)
      const body = await response.text()
      const splitMs = performance.now() - sent
      if (!response.ok) return
      const value: unknown = JSON.parse(body)
      assert(record(value) && record(value.answer) && Array.isArray(value.pictures))
      const { answer, from, to } = value.answer
      assert(typeof from === 'number' && typeof to === 'number')
      const pictures = value.pictures.map((p: unknown) => Buffer.from(String(p), 'base64'))
      verify(job, { answer, pictures })
      // The guest clock has whole ms. Keep the steps inside the total.
      const splitInMs = Math.min(splitMs, Math.max(0, from - performance.timeOrigin - sent))
      const splitRunMs = Math.min(splitMs - splitInMs, to - from)
      return { splitInMs, splitRunMs, splitOutMs: splitMs - splitInMs - splitRunMs, splitMs }
    }
    const first = await invoke()
    const warm = await invoke()
    const afterMs = performance.now() - start
    return first && warm
      ? { measurements: { ...warm, splitFirstRunMs: first.splitRunMs }, afterMs }
      : { unavailable: { splitMs: 'The second worker refused the job' }, afterMs }
  } finally {
    await worker.dispose()
  }
}
async function run() {
  const { mode, job, file, bytes, calls, debug, inputMs } = argumentsForCell()
  const direct = mode === 'direct',
    bound = mode === 'binding'
  const { call, timing, measurements, checks } = samples(job)
  const text = (debug && !bound ? stops : '') + readFileSync(file, 'utf8')
  const socket = debug ? await port() : 0
  const startup = performance.now()
  const worker = direct
    ? directWorker(text, socket)
    : await local(text, bound, 'trial', socket, debug ? stops : '')
  try {
    await (await worker.dispatchFetch(await worker.ready)).text()
    if (!debug) measurements.startupMs = performance.now() - startup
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
      const headers = performance.now()
      const body = await response.text()
      const ms = performance.now() - start
      if (!debug) {
        measurements.toHeadersMs = (measurements.toHeadersMs ?? 0) + headers - start
        measurements.drainMs = (measurements.drainMs ?? 0) + ms - (headers - start)
        measurements.requestBytes = input.length + (direct ? 0 : Buffer.byteLength(code))
      }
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
    const parts = debug ? null : await split(mode, job, text, bytes)
    Object.assign(measurements, parts?.measurements)
    const { unavailable, afterMs } = parts ?? {}
    console.log(
      JSON.stringify({ timing, memory, measurements, versions, checks, unavailable, afterMs }),
    )
  } finally {
    await worker.dispose()
  }
}
// Fixed test code. Use two independent agent instances, as in the public example.
// The host must hold both calls before either returns. Only the digest leaves it.
async function users() {
  const worker = await local(
    `let entered=0
    export async function run(file) {
      entered++
      for(let n=0; entered<2; n++) {
        if(n===500) throw Error('The requests did not overlap')
        await new Promise(resolve=>setTimeout(resolve,5))
      }
      const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',file))
      const digest=Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('')
      return {answer:{entered,digest}}
    }`,
    true,
  )
  try {
    await worker.ready
    async function check(name: string, file: Uint8Array) {
      const code = `const name=${JSON.stringify(name)}
        export default async tools=>{
          const size=await tools.size()
          const {answer}=await tools.run()
          const consumed=(await tools.size())===undefined
          let refused=false
          try{await tools.run()}catch{refused=true}
          return {answer:{name,size,consumed,refused,...answer}}
        }`
      const response = await post(worker, code, file)
      assert.equal(response.status, 200)
      const expected = {
        name,
        size: file.length,
        consumed: true,
        refused: true,
        entered: 2,
        digest: hash(file),
      }
      const result: unknown = await response.json()
      assert.deepEqual(result, { answer: expected, pictures: [] })
      return expected
    }
    const results = await Promise.all([
      check('first.pdf', inputs.page),
      check('second.jpg', inputs.thumbnail),
    ])
    console.log(JSON.stringify({ workerd: version('workerd'), results }))
  } finally {
    await worker.dispose()
  }
}

if (import.meta.main) {
  if (process.argv[2] === '--users') await users()
  else await run().catch(failure)
}
