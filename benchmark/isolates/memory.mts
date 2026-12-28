import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'

// As in examples/cloudflare-pdf-page/memory.ts. The inspector needs a pause
// to see short-lived arrays while synchronous code runs.
export const stops = `{
let made = 0
for (const name of ['ArrayBuffer','Uint8Array','Uint8ClampedArray','Int8Array','Uint16Array',
                    'Int16Array','Uint32Array','Int32Array','Float32Array','Float64Array']) {
  const counted = new Proxy(globalThis[name], { construct(type, values, target) {
    const array = Reflect.construct(type, values, target === counted ? type : target)
    if (typeof values[0] === 'number' && (made += array.byteLength) > 2e6) { made = 0; debugger }
    return array
  } })
  globalThis[name] = counted
}
}\n`

export async function port() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  await new Promise((resolve) => server.close(resolve))
  return address.port
}

export function meter() {
  const tick = 1000 / Number(execFileSync('getconf', ['CLK_TCK']))
  const children = execFileSync('ps', [
    '-o',
    'pid=,comm=',
    '--ppid',
    String(process.pid),
  ]).toString()
  const pid = /(\d+) workerd/.exec(children)?.[1]
  assert(pid)
  return () => {
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ')
    assert(fields)
    return (Number(fields[11]) + Number(fields[12])) * tick
  }
}

function record(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null
}

export async function inspect(
  port: number,
  name: string,
  endpoints?: (before: number, after: number) => void,
) {
  const list: unknown = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  assert(Array.isArray(list))
  const target: unknown = list.find((item: unknown) => record(item) && item.id === name)
  assert(record(target) && typeof target.webSocketDebuggerUrl === 'string', name)
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open')
  let id = 0,
    peak = 0
  const pending = new Map<number, (value: unknown) => void>()
  function send(method: string) {
    socket.send(JSON.stringify({ id: ++id, method }))
    return new Promise<unknown>((resolve) => pending.set(id, resolve))
  }
  async function sample() {
    const usage = await send('Runtime.getHeapUsage')
    assert(
      record(usage) &&
        typeof usage.usedSize === 'number' &&
        typeof usage.backingStorageSize === 'number',
    )
    const bytes = usage.usedSize + usage.backingStorageSize
    peak = Math.max(peak, bytes)
    return bytes
  }
  socket.onmessage = async ({ data }) => {
    const message: unknown = JSON.parse(data)
    assert(record(message))
    if (typeof message.id === 'number') {
      const resolve = pending.get(message.id)
      pending.delete(message.id)
      if (typeof resolve === 'function') resolve(message.result)
    } else if (message.method === 'Debugger.paused') {
      await sample()
      await send('Debugger.resume')
    }
  }
  await send('Debugger.enable')
  const before = await sample()
  return async () => {
    const after = await sample()
    endpoints?.(before, after)
    socket.close()
    return peak / 1e6
  }
}
