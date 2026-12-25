// Make the picture of @purejsimage/pi for https://pi.dev/packages from a real run of Pi.
// Run npm run build -w @purejsimage/pi, and then node scripts/pi-gallery-picture.ts.
// The model is a stand-in that makes one fixed call. Everything below the call is what Pi sent back to it.
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { chromium } from '@playwright/test'

const question = 'What is in nuclei.tif?'
const call = { path: 'nuclei.tif' }
const cli = resolve('node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js')
// Read and not imported: an install without the workspaces does not have Pi, and must pass typecheck.
const manifest = await readFile('node_modules/@earendil-works/pi-coding-agent/package.json', 'utf8')
const version = /"version": "([^"]+)"/u.exec(manifest)?.[1]

interface Part {
  readonly type: string
  readonly text?: string
  readonly image_url?: { readonly url: string }
}
interface Message {
  readonly role: string
  readonly content: string | Part[] | null
}

const requests: { messages: Message[] }[] = []
const server = createServer(async (request, response) => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  requests.push(JSON.parse(Buffer.concat(chunks).toString()))
  const first = requests.length === 1
  const tool = { name: 'purejsimage_look', arguments: JSON.stringify(call) }
  const delta = first
    ? { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: tool }] }
    : { content: 'Done.' }
  const part = (choice: object) =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'stand-in', choices: [{ index: 0, ...choice }] })}\n\n`
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.end(
    part({ delta: { role: 'assistant', ...delta }, finish_reason: null }) +
      part({ delta: {}, finish_reason: first ? 'tool_calls' : 'stop' }) +
      'data: [DONE]\n\n',
  )
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
if (!address || typeof address === 'string') throw new Error('The server has no port')

const home = await mkdtemp(join(tmpdir(), 'purejsimage-pi-'))
try {
  await mkdir(join(home, 'agent'))
  await mkdir(join(home, 'project'))
  await copyFile('docs-astro/public/demo-data/app/nuclei.tif', join(home, 'project/nuclei.tif'))
  const local = {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    api: 'openai-completions',
    apiKey: 'not-a-key',
    models: [{ id: 'stand-in', input: ['text', 'image'] }],
  }
  await writeFile(join(home, 'agent/models.json'), JSON.stringify({ providers: { local } }))
  for (const args of [
    ['install', resolve('packages/pi')],
    ['--model', 'local/stand-in', '--no-session', '--print', question],
  ]) {
    const run = promisify(execFile)(process.execPath, [cli, ...args], {
      cwd: join(home, 'project'),
      timeout: 60_000,
      // An empty home, without the accounts and settings of this computer.
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: home,
        PI_CODING_AGENT_DIR: join(home, 'agent'),
        PI_OFFLINE: '1',
      },
    })
    run.child.stdin?.end()
    await run
  }
} finally {
  await rm(home, { recursive: true, force: true })
  server.close()
}

const answer = requests[1]?.messages ?? []
const parts = (message: Message): Part[] =>
  typeof message.content === 'string'
    ? [{ type: 'text', text: message.content }]
    : (message.content ?? [])
const text = answer
  .filter(({ role }) => role === 'tool')
  .flatMap(parts)
  .map((part) => part.text ?? '')
  .join('\n')
const picture = answer.flatMap(parts).find((part) => part.image_url)?.image_url?.url
if (!text.startsWith('nuclei.tif: TIFF') || !picture)
  throw new Error(`No picture came back: ${text}`)

const escaped = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
await page.setContent(`<!doctype html><style>
  body { margin: 0; padding: 44px 48px; box-sizing: border-box; height: 1000px; background: #1b1d23; color: #d5d8df; font: 25px/1.42 'DejaVu Sans Mono', monospace; display: grid; grid-template: auto auto 1fr auto / 1fr 900px; gap: 0 40px }
  h1, h2 { grid-column: 1 / 3; margin: 0; font: inherit }
  h1 { font-size: 46px; color: #fff } h1::before { content: '> '; color: #8fbcff }
  h2 { font-size: 34px; margin: 10px 0 30px; color: #9fd8a4 } h2 span { color: #d5d8df }
  p { margin: 0 0 18px } p:first-child { color: #fff }
  img { width: 900px; display: block; border-radius: 8px } figure { margin: 0 }
  footer { grid-column: 1 / 3; font-size: 23px; color: #a6acb8 }
</style><h1>${escaped(question)}</h1><h2>purejsimage_look <span>${escaped(JSON.stringify(call))}</span></h2>
<div>${text
  .split('\n')
  .map((line) => `<p>${escaped(line)}</p>`)
  .join('')}</div><figure><img src="${picture}"></figure>
<footer>What the tool sends to the model, recorded with Pi ${version}. A test script made the call. Image: BBBC039, CC0.</footer>`)
await page.screenshot({ path: 'docs-astro/public/assets/pi-gallery.png' })
await browser.close()
