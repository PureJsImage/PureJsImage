// node memory.ts paper.pdf [page] [width]
// Miniflare does not enforce the 128 MB of an isolate, so this measures a page in a new workerd
// process. Linux only, because it reads /proc.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { localWorker } from './local.ts'

const [path = '', page = '1', width = '800'] = process.argv.slice(2)
const pdf = readFileSync(path)

// The inspector cannot interrupt code that runs. This stops the Worker after each 2 MB of new
// arrays, so that it can answer. The arrays and the result stay the same. A small page may never
// stop, so there is also one sample before and one after it.
const stops = `{ let made = 0
for (const name of ['ArrayBuffer', 'Uint8Array', 'Uint8ClampedArray', 'Int8Array', 'Uint16Array',
  'Int16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array']) {
  const counted = new Proxy(globalThis[name], { construct(type, values, target) {
    const array = Reflect.construct(type, values, target === counted ? type : target)
    if (typeof values[0] === 'number' && (made += array.byteLength) > 2e6) { made = 0; debugger }
    return array
  } })
  globalThis[name] = counted
} }`

const plain = await measure(false)
const stopped = await measure(true)
assert.equal(stopped.answer, plain.answer)
console.log(`${path}, page ${page}, ${width} pixels wide: ${plain.answer}`)
console.log(
  `JavaScript heap and ArrayBuffers, highest of ${stopped.samples} samples: ${(stopped.peak / 1e6).toFixed(1)} MB`,
)
console.log(`Process memory above an idle Worker: ${(plain.memory / 1e6).toFixed(0)} MB`)
console.log(`CPU time: ${plain.cpu.toFixed(1)} s`)

async function measure(stop: boolean) {
  const inspectorPort = await freePort()
  const { workerd } = await localWorker({ inspectorPort, before: stop ? stops : '' })
  try {
    const url = await workerd.ready
    await (await workerd.dispatchFetch(url)).text()
    const children = execFileSync('ps', ['-o', 'pid=,comm=', '--ppid', `${process.pid}`])
    const pid = /(\d+) workerd/.exec(children.toString())?.[1]
    assert(pid)
    const status = (name: string) =>
      1024 *
      Number(
        new RegExp(`${name}:\\s+(\\d+)`).exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1],
      )
    const cpu = () => {
      const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ') ?? []
      return (Number(fields[11]) + Number(fields[12])) / 100
    }

    let [peak, samples] = [0, 0]
    const inspector = stop ? await inspect(inspectorPort) : undefined
    const sample = async () => {
      if (!inspector) return
      const { usedSize, backingStorageSize } = await inspector.send('Runtime.getHeapUsage')
      assert(usedSize !== undefined && backingStorageSize !== undefined)
      peak = Math.max(peak, usedSize + backingStorageSize)
      samples++
    }
    inspector?.on('Debugger.paused', async () => {
      await sample()
      await inspector.send('Debugger.resume')
    })
    await inspector?.send('Debugger.enable')
    await sample()

    const [idle, before] = [status('VmRSS'), cpu()]
    const query = new URLSearchParams({ page, width })
    const response = await workerd
      .dispatchFetch(new URL(`/?${query}`, url), { method: 'POST', body: pdf })
      .catch(() => {
        throw new Error('The Worker refused the upload. Compare its size with maxInputBytes.')
      })
    const body = await response.arrayBuffer()
    const text = response.ok ? `${body.byteLength} bytes` : Buffer.from(body).toString()
    await sample()
    inspector?.close()
    return {
      answer: `HTTP ${response.status}, ${text}`,
      peak,
      samples,
      memory: status('VmHWM') - idle,
      cpu: cpu() - before,
    }
  } finally {
    await workerd.dispose()
  }
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const address = server.address()
  assert(address && typeof address === 'object')
  await new Promise((resolve) => server.close(resolve))
  return address.port
}

/** A small client for the DevTools protocol. */
async function inspect(port: number) {
  const [target] = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  let last = 0
  const answers = new Map<number, (result: Record<string, number>) => void>()
  const events = new Map<string, () => void>()
  socket.onmessage = ({ data }) => {
    const { id, method, result } = JSON.parse(data)
    const run = id ? answers.get(id) : events.get(method)
    if (typeof run === 'function') run(result)
  }
  return {
    on: (method: string, run: () => void) => events.set(method, run),
    close: () => socket.close(),
    send(method: string) {
      last++
      const id = last
      socket.send(JSON.stringify({ id, method }))
      return new Promise<Record<string, number>>((resolve) => answers.set(id, resolve))
    },
  }
}
