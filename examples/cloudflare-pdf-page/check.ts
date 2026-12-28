import assert from 'node:assert/strict'
import { once } from 'node:events'
import { type IncomingMessage, request } from 'node:http'
import { setTimeout } from 'node:timers/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { localWorker } from './local.ts'

// Page 1 has a line of text and a red box. Page 2 is a drawing of 200,000 crossing lines.
let lines = ''
for (let i = 0; i < 200_000; i++) {
  lines += `${(i * 37) % 200} ${(i * 61) % 100} m ${(i * 53) % 200} ${(i * 29) % 100} l S\n`
}
const text = '1 0 0 rg 20 10 60 30 re f 0 g BT /F1 20 Tf 20 60 Td (Total 42) Tj ET'
const pdf = makePdf([text, lines])
const small = makePdf([text])

const { workerd, bytes } = await localWorker()
assert(bytes < 2_000_000)
const url = await workerd.ready
const images = createImageLibrary([jpegCodec, pngCodec])
const post = (query: string, body: Uint8Array = pdf) =>
  workerd.dispatchFetch(new URL(`/?${query}`, url), { method: 'POST', body })

/** Start an upload and send only its headers. */
function start(query: string, headers: Record<string, string | number>, base = url) {
  const signal = AbortSignal.timeout(10_000)
  const upload = request(new URL(`/?${query}`, base), { method: 'POST', headers, signal })
  upload.on('error', () => {})
  upload.flushHeaders()
  return upload
}

try {
  for (const format of ['png', 'jpeg'] as const) {
    const response = await post(`width=800&format=${format}`)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), `image/${format}`)
    assert.equal(response.headers.get('X-Pages'), '2')
    // The file has no font of its own, and the answer says so.
    assert.match(decodeURIComponent(response.headers.get('X-Notes') ?? ''), /Helvetica/)
    const file = new Uint8Array(await response.arrayBuffer())
    const { data, width, height } = await (await images.open(file)).toRaw({ format: 'rgba8' })
    assert.deepEqual([width, height], [800, 400])
    const pixel = (x: number, y: number) => [...data.subarray((y * width + x) * 4).subarray(0, 3)]
    const near = (found: number[], wanted: number[]) =>
      assert(
        found.every((value, i) => Math.abs(value - (wanted[i] ?? 0)) < 4),
        `${found}`,
      )
    near(pixel(200, 300), [255, 0, 0])
    near(pixel(600, 300), [255, 255, 255])
    let ink = 0
    for (let y = 80; y < 170; y++) for (let x = 80; x < 500; x++) if (pixel(x, y)[0] === 0) ink++
    assert(ink > 2_000, `${ink} black pixels of text`)
    console.log(format, `${width} x ${height}`, file.length, 'bytes')
  }

  const heavy = await post('page=2')
  assert.equal(heavy.status, 413)
  assert.match(await heavy.text(), /Page 2 needs more memory/)
  assert.equal((await post('page=3')).status, 422)
  assert.equal((await post('', Buffer.from('not a PDF'))).status, 422)
  // A file that needs a password: the stored check value does not fit an empty one.
  const zeros = '00'.repeat(32)
  const lock = `/Encrypt<</Filter/Standard/V 1/R 2/P -4/O<${zeros}>/U<${zeros}>>>/ID[<00><00>]/Root`
  const locked = Buffer.from(small.toString('latin1').replace('/Root', lock), 'latin1')
  const refused = await post('', locked)
  assert.equal(refused.status, 422)
  assert.match(await refused.text(), /password/)
  assert.equal((await workerd.dispatchFetch(url)).status, 405)

  // The Worker answers these from the headers. A client that still sends could miss the answer.
  const length = { 'Content-Length': 1_000 }
  for (const [status, query, headers] of [
    [400, 'width=5000', length],
    [400, 'page=0', length],
    [400, 'format=gif', length],
    [411, '', { 'Transfer-Encoding': 'chunked' }],
    [413, '', { 'Content-Length': 12_000_001 }],
  ] as const) {
    const upload = start(query, headers)
    const [answer] = (await once(upload, 'response')) as [IncomingMessage]
    assert.equal(answer.statusCode, status, query)
    upload.destroy()
  }

  // While one upload is under way, a second page has to wait. Give the upload time to arrive first.
  const slow = start('', length)
  await setTimeout(500)
  let second = await post('', small)
  assert.equal(second.status, 503)
  assert.equal(second.headers.get('Retry-After'), '2')
  slow.destroy()
  for (let i = 0; i < 50 && second.status === 503; i++) {
    await setTimeout(100)
    second = await post('', small)
  }
  assert.equal(second.status, 200)
  console.log('One page at a time: 503, then 200')
} finally {
  await workerd.dispose()
}

// The same Worker with a clock that runs 30 times as fast, so an upload may take 1 s.
const fast = await localWorker({
  before: `{ const { setTimeout: wait } = globalThis, { now } = Date
globalThis.setTimeout = (run, ms) => wait(run, ms / 30)
Date.now = () => now() * 30 }`,
})
try {
  const url = await fast.workerd.ready
  const upload = start('', { 'Content-Length': 1_000 }, url)
  const stopped = once(upload, 'response') as Promise<[IncomingMessage]>
  upload.write('%')
  await setTimeout(500)
  const send = () => fast.workerd.dispatchFetch(url, { method: 'POST', body: small })
  assert.equal((await send()).status, 503)
  const [answer] = await stopped
  assert.equal(answer.statusCode, 400)
  // The client still holds its connection open.
  assert.equal((await send()).status, 200)
  upload.destroy()
  console.log('Slow upload: 400, then the next page')
} finally {
  await fast.workerd.dispose()
}

/** A PDF with one page of 200 x 100 points for each text of drawing commands. */
function makePdf(pages: readonly string[]) {
  const ids = pages.map((_, i) => 4 + 2 * i)
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Kids[${ids.map((id) => `${id} 0 R`).join(' ')}]/Count ${ids.length}>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    ...pages.flatMap((commands, i) => [
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + 2 * i} 0 R>>`,
      `<</Length ${commands.length}>>\nstream\n${commands}\nendstream`,
    ]),
  ]
  let file = '%PDF-1.4\n'
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  objects.forEach((object, i) => {
    table += `${String(file.length).padStart(10, '0')} 00000 n \n`
    file += `${i + 1} 0 obj\n${object}\nendobj\n`
  })
  const start = file.length
  file += `${table}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF\n`
  return Buffer.from(file, 'latin1')
}
