import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { local, post } from './local.ts'
import { library } from './module.ts'
import { direct, report } from './sample.ts'

const pdf = report()
const checkout = process.argv.includes('--checkout')
const worker = await local(await library('page', checkout), 'both')
try {
  const response = await post(worker, direct, pdf)
  const body = await response.text()
  assert.equal(response.status, 200, body)
  assert.match(body, /"pictures":\["iVBOR/)
  const other = await post(
    worker,
    `export default async tools => {
      const result = await tools.run()
      try { await tools.run() } catch { return result }
      throw Error('A second call read the file')
    }`,
    pdf,
    true,
  )
  assert.equal(await other.text(), body)
  const heavy = await post(
    worker,
    `import {openPdfPages} from './image.js'
    export default async file=>{
      const doc=await openPdfPages(file,{limits:{maxWorkingBytes:1024}})
      return {answer:await doc.draw(1,{width:800})}
    }`,
    pdf,
  )
  assert.equal(heavy.status, 413, await heavy.text())
  const send = (code: string) => post(worker, `export default async file=>{${code}}`, pdf)
  const target = await worker.ready
  assert.equal((await fetch(target)).status, 405)
  const denied = await send(`
    let network = false
    try { await fetch('${target}'); network = true } catch {}
    return { answer:[network,typeof globalThis.process?.env?.LOADER,typeof require,typeof Worker] }
  `)
  assert.deepEqual(await denied.json(), {
    answer: [false, 'undefined', 'undefined', 'undefined'],
    pictures: [],
  })
  const bindings = await post(
    worker,
    `import {env} from 'cloudflare:workers'
    export default () => ({answer: Object.keys(env)})`,
    pdf,
  )
  assert.deepEqual(await bindings.json(), { answer: [], pictures: [] })
  const broken = await worker.dispatchFetch('http://host/', {
    method: 'POST',
    headers: { 'Agent-Bytes': '1' },
    body: Buffer.of(255, 1),
  })
  assert.equal(broken.status, 400)
  const secret = await post(
    worker,
    "import other from './library.txt';export default ()=>({answer:other})",
    pdf,
  )
  assert.equal(secret.status, 422)
  const remember = 'const old=globalThis.last; globalThis.last=file; return {answer:!!old}'
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await (await send(remember)).json(), { answer: false, pictures: [] })
  assert.equal((await send('return {answer:"a".repeat(1200000)}')).status, 413)
  assert.equal((await send(`return {answer:"a"}${' '.repeat(16384)}`)).status, 413)
  // Send just the headers. The Worker can refuse before reading the body.
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const upload = request(
      target,
      {
        method: 'POST',
        headers: { 'Agent-Bytes': '1', 'Content-Length': '12000002' },
        signal: AbortSignal.timeout(5000),
      },
      (response) => {
        resolve(response.statusCode)
        upload.destroy()
      },
    )
    upload.on('error', reject)
    upload.flushHeaders()
  })
  assert.equal(status, 413)
  // An unbounded loop can block local workerd, including its timers. Watch only our child.
  const children = execFileSync('ps', [
    '-o',
    'pid=,comm=',
    '--ppid',
    String(process.pid),
  ]).toString()
  const pid = /(\d+) workerd/.exec(children)?.[1]
  assert(pid)
  const ticks = () =>
    Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ')[11])
  const start = ticks()
  const loop = send('for (;;) {}').then(
    (r) => r.status,
    () => 0,
  )
  const deadline = Date.now() + 5000
  while (ticks() - start < 8 && Date.now() < deadline) await sleep(25)
  const used = ticks() - start
  process.kill(Number(pid), 'SIGKILL')
  assert(used >= 8)
  assert.notEqual(await loop, 200)
  console.log('Local watchdog stopped workerd after', used, 'CPU ticks')
} finally {
  await worker.dispose()
}
