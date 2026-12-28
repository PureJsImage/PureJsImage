import { WorkerEntrypoint } from 'cloudflare:workers'
import { run } from 'job'
import library from './library.txt'

const files = new Map<string, Uint8Array>()

// The host chooses the operation. The agent can run it once and cannot name a file.
export class Tools extends WorkerEntrypoint<unknown, { id: string }> {
  size() {
    return files.get(this.ctx.props.id)?.length
  }
  async run() {
    const id = this.ctx.props.id
    const file = files.get(id)
    if (!file) throw new Error('Send a new request for another operation')
    files.delete(id)
    return run(file)
  }
}

const main = `import agent from './agent.js'
export default {
  async fetch(request, env, ctx) {
    try {
      const input = ctx.props.tools ?? new Uint8Array(await request.arrayBuffer())
      const {answer, pictures = []} = await agent(input)
      const encode = bytes => {
        let text = ''
        for (let i=0; i<bytes.length; i+=8192) text += String.fromCharCode(...bytes.subarray(i,i+8192))
        return btoa(text)
      }
      return Response.json({ answer, pictures: pictures.map(encode) })
    } catch(error) {
      return new Response(null, {status: error?.code === 'LIMIT_EXCEEDED' ? 413 : 422})
    }
  }
}`

function refuse(status: number, message: string) {
  return Response.json({ error: message }, { status })
}

interface Host {
  LOADER: WorkerLoader
  // Only the benchmark sets this. Use a private session with fixed code and inputs.
  SESSION?: string
}

const host = {
  async fetch(
    request: Request,
    env: Host,
    ctx: { exports: { Tools(options: { props: { id: string } }): unknown } },
  ) {
    if (request.method !== 'POST') return refuse(405, 'POST the code followed by the file')
    const length = Number(request.headers.get('Content-Length') ?? NaN)
    const cut = Number(request.headers.get('Agent-Bytes'))
    if (!Number.isSafeInteger(length)) return refuse(411, 'Set Content-Length')
    if (!Number.isSafeInteger(cut) || cut < 1 || cut >= length)
      return refuse(400, 'Set Agent-Bytes to the length of the code in UTF-8 and append one file')
    if (cut > 16_384 || length - cut > 12_000_000)
      return refuse(413, 'Send at most 16 KiB of code and 12 MB of data')
    let upload: ArrayBuffer
    let code: string
    try {
      upload = await request.arrayBuffer()
      if (upload.byteLength !== length) return refuse(400, 'Send the complete upload')
      code = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(upload, 0, cut))
    } catch {
      return refuse(400, 'Send the complete upload with the code in UTF-8')
    }
    const file = new Uint8Array(upload, cut)
    const id = crypto.randomUUID()
    const modules: Record<string, string> = { 'main.js': main, 'agent.js': code }
    const props = library ? {} : { tools: ctx.exports.Tools({ props: { id } }) }
    if (library) modules['image.js'] = library
    else files.set(id, file)
    try {
      const config = {
        compatibilityDate: '2026-12-08',
        mainModule: 'main.js',
        modules,
        globalOutbound: null,
        limits: { cpuMs: 3000, subRequests: 4 },
      }
      const worker = env.SESSION
        ? env.LOADER.get(env.SESSION, () => config)
        : env.LOADER.load(config)
      const entry = worker.getEntrypoint(undefined, { props })
      const result = await entry.fetch('https://input.invalid/', {
        method: 'POST',
        redirect: 'manual',
        body: library ? file : null,
      })
      if (result.status === 413) return refuse(413, 'Use a smaller file or draw a smaller region')
      if (!result.ok || !result.body)
        return refuse(422, 'Check the file, agent and selected operation')
      // Never forward headers or trust a size reported by the agent.
      const reader = result.body.getReader()
      const output = new Uint8Array(1_000_000)
      let used = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (used + value.length > output.length) {
          void reader.cancel()
          return refuse(413, 'Return under 1 MB including base64 pictures')
        }
        output.set(value, used)
        used += value.length
      }
      return new Response(output.subarray(0, used), {
        headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' },
      })
    } catch {
      return refuse(422, 'Check the module imports and reduce the work per request')
    } finally {
      files.delete(id)
    }
  },
}

// The local stress example admits at most four uploads per host isolate.
// A slot covers reading the input and draining the agent's response.
let active = 0
let instance: string | undefined
export default {
  async fetch(...args: Parameters<typeof host.fetch>) {
    const [request, env] = args
    if (env.SESSION !== 'stress') return host.fetch(...args)
    instance ??= crypto.randomUUID()
    if (request.method === 'GET') return Response.json({ instance, active })
    if (active >= 4) return refuse(429, 'Four jobs are active. Try again when one finishes.')
    active++
    try {
      const response = await host.fetch(...args)
      response.headers.set('X-Host-Instance', instance)
      return response
    } finally {
      active--
    }
  },
}
