import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import purejsimage from '@purejsimage/pi'
import { inspect } from 'purejsimage'

const extension: (pi: ExtensionAPI) => void = purejsimage
const resolved = (name: string) => fileURLToPath(import.meta.resolve(name))
const cli = join(resolved('@earendil-works/pi-coding-agent'), '../bundle/cli.js')
const packed = join(resolved('@purejsimage/pi'), '../../..')

const home = await realpath(await mkdtemp(join(tmpdir(), 'purejsimage-pi-')))
after(() => rm(home, { recursive: true, force: true }))
const project = join(home, 'project')
await mkdir(project)

/** Four planes of 32 x 32 pixels: a TIFF from ImageJ with two channels and two slices. */
function stack() {
  const note = Buffer.from('ImageJ=1.53t\nimages=4\nchannels=2\nslices=2\nhyperstack=true\n\0')
  const [side, planes, tags] = [32, 4, 9]
  const size = side * side
  const start = 8 + note.length + (note.length & 1)
  const directory = 2 + 12 * tags + 4
  const file = Buffer.alloc(start + planes * (size + directory))
  file.write('II*\0', 'latin1')
  file.writeUInt32LE(start + planes * size, 4)
  note.copy(file, 8)
  for (let plane = 0; plane < planes; plane++) {
    const data = start + plane * size
    for (let i = 0; i < size; i++) file[data + i] = (plane + 1) * ((i % side) + 1)
    let at = start + planes * size + plane * directory
    at = file.writeUInt16LE(tags, at)
    for (const [tag, type, count, value] of [
      [256, 4, 1, side],
      [257, 4, 1, side],
      [258, 3, 1, 8],
      [259, 3, 1, 1],
      [262, 3, 1, 1],
      [270, 2, note.length, 8],
      [273, 4, 1, data],
      [278, 4, 1, side],
      [279, 4, 1, size],
    ] as const)
      at = file.writeUInt32LE(
        value,
        file.writeUInt32LE(count, file.writeUInt16LE(type, file.writeUInt16LE(tag, at))),
      )
    file.writeUInt32LE(plane + 1 < planes ? at + 4 : 0, at)
  }
  return file
}

/** What the model answers, one after the other: a call of the tool, or text. */
type Turn = string | Record<string, unknown>
let turns: Turn[] = []
const requests: string[] = []
const server = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => chunks.push(chunk))
  request.on('end', () => {
    requests.push(Buffer.concat(chunks).toString())
    const turn = turns.shift() ?? 'done'
    const delta =
      typeof turn === 'string'
        ? { content: turn }
        : {
            tool_calls: [
              {
                index: 0,
                id: `call_${requests.length}`,
                type: 'function',
                function: { name: 'purejsimage_look', arguments: JSON.stringify(turn) },
              },
            ],
          }
    const part = (choice: object) =>
      `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'eyes', choices: [{ index: 0, ...choice }] })}\n\n`
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(
      part({ delta: { role: 'assistant', ...delta }, finish_reason: null }) +
        part({ delta: {}, finish_reason: typeof turn === 'string' ? 'stop' : 'tool_calls' }) +
        'data: [DONE]\n\n',
    )
  })
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
after(() => server.close())
const address = server.address()
assert(address && typeof address === 'object')

const agent = join(home, 'agent')
await mkdir(agent)
await writeFile(
  join(agent, 'models.json'),
  JSON.stringify({
    providers: {
      local: {
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        api: 'openai-completions',
        apiKey: 'not-a-key',
        models: [
          { id: 'eyes', input: ['text', 'image'] },
          { id: 'words', input: ['text'] },
        ],
      },
    },
  }),
)

/** Run Pi in an empty home, without the accounts or settings of this computer. */
async function pi(...args: string[]) {
  const run = promisify(execFile)(process.execPath, [cli, ...args], {
    cwd: project,
    timeout: 60_000,
    maxBuffer: 1e8,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: home,
      PI_CODING_AGENT_DIR: agent,
      PI_OFFLINE: '1',
    },
  })
  run.child.stdin?.end()
  return (await run).stdout
}

interface Message {
  readonly role: string
  readonly content: unknown
}
function sent(index: number) {
  const body: { messages: Message[]; tools: { function: { name: string } }[] } = JSON.parse(
    requests[index] ?? '{}',
  )
  const { messages, tools } = body
  return {
    messages,
    text: JSON.stringify(messages),
    names: tools.map((tool) => tool.function.name),
  }
}
const ask = (model: string, ...more: string[]) =>
  pi('--model', `local/${model}`, '--no-session', ...more, '--print', 'What does cells.tif show?')

test('Pi installs the package, offers the tool on the first turn and sees the planes', async () => {
  assert.equal(typeof extension, 'function')
  await writeFile(join(project, 'cells.tif'), stack())
  assert.equal((await inspect(join(project, 'cells.tif'))).status, 'open')
  await pi('install', packed)
  assert.match(await readFile(join(agent, 'settings.json'), 'utf8'), /pi/)

  turns = [{ path: 'cells.tif' }, { path: 'cells.tif', plane: 'channel=1,z=1' }, 'A ramp.']
  assert.match(await ask('eyes'), /A ramp\./)
  assert.equal(requests.length, 3)

  const first = sent(0)
  assert(first.names.includes('purejsimage_look') && first.names.includes('read'))
  assert.match(first.text, /purejsimage_look: Show TIFF, PSD, DICOM/)
  assert.match(first.text, /Do not convert the file first/)

  const second = sent(1)
  assert.match(second.text, /channel 0 to 1, z 0 to 1/)
  assert.match(second.text, /ask the person/)
  assert.equal(second.text.match(/data:image\/jpeg;base64,/gu)?.length, 1)

  const third = sent(2)
  assert.match(third.text, /channel\\" 1/)
  assert.match(third.text, /data:image\/png;base64,/)
})

test('Pi keeps to its folder, and a model without vision gets text', async () => {
  requests.length = 0
  await writeFile(join(home, 'private.tif'), stack())
  turns = [{ path: '../private.tif' }, { path: 'cells.tif' }, 'No.']
  await ask('words')
  assert.match(sent(1).text, /only opens files below/)
  assert.match(sent(2).text, /channel 0 to 1/)
  assert.doesNotMatch(sent(2).text, /data:image/)

  requests.length = 0
  turns = [{ path: '../private.tif' }, 'Yes.']
  await ask('words', '--purejsimage-folder', home)
  assert.match(sent(1).text, /channel 0 to 1/)
})
