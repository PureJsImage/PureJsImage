import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { tesseract } from '../examples/scans/tesseract.ts'
import { visionModel } from '../examples/scans/vision-model.ts'
import { cite } from '../src/cite/index.ts'
import { sheet } from './helpers/cite.ts'
import { scanOf } from './helpers/scan.ts'

let scan: Uint8Array
beforeAll(async () => {
  scan = await scanOf(
    sheet(
      [
        ['Fan', 20, 100],
        ['Power', 120, 100],
        ['High', 20, 80],
        ['23.4', 120, 80],
      ],
      '',
      '',
      '200 130',
    ),
  )
})
afterEach(() => {
  vi.unstubAllEnvs()
})

/** Written by hand in the form that the service documents. No request was sent for it. */
const reply = (stop_reason = 'end_turn') => ({
  id: 'msg_example',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-6',
  stop_reason,
  content: [
    { type: 'thinking', thinking: '', signature: '' },
    {
      type: 'text',
      text: JSON.stringify({
        words: [
          { text: 'Fan', x: 83, y: 95, width: 66, height: 32 },
          { text: 'Power', x: 500, y: 95, width: 110, height: 32 },
          { text: 'High', x: 83, y: 178, width: 80, height: 40 },
          { text: '23.4', x: 500, y: 178, width: 76, height: 32 },
        ],
      }),
    },
  ],
})

it('are the examples of the guide', async () => {
  const guide = await readFile('docs/scans.md', 'utf8')
  const code = [...guide.matchAll(/```ts\n(.*?)```/gsu)].map(([, text]) => text)
  const files = ['tesseract', 'vision-model'].map((name) => `examples/scans/${name}.ts`)
  expect(code).toEqual(await Promise.all(files.map(async (file) => readFile(file, 'utf8'))))
})

it('asks a vision model for the words, and sends a picture that it takes as it is', async () => {
  const requests: { url: string; init: RequestInit | undefined }[] = []
  const send: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), init })
    return Response.json(reply())
  }
  const words = visionModel('no-key', send)
  const { found, citations } = await cite(scan, { find: '23.4', words })
  expect(found).toBe('yes')
  expect(citations[0]?.regions.map(({ role, text }) => [role, text])).toContainEqual([
    'label',
    'High',
  ])
  expect(citations[0]?.notes.join()).toContain('claude-opus-5-6 read these words')
  expect(requests).toHaveLength(1)

  // A large page is made smaller, and its boxes are scaled back.
  const large = await sharp({
    create: { width: 3000, height: 400, channels: 3, background: '#fff' },
  })
    .png()
    .toBuffer()
  const page = { bytes: large, width: 3000, height: 400, page: 1, dpi: 300 }
  const { signal } = new AbortController()
  const answer = await words({ ...page, signal })
  const body = JSON.parse(String(requests[1]?.init?.body))
  const [image] = body.messages[0].content
  const sent = await sharp(Buffer.from(image.source.data, 'base64')).metadata()
  expect(Math.max(sent.width, sent.height)).toBeLessThanOrEqual(2576)
  expect(Math.ceil(sent.width / 28) * Math.ceil(sent.height / 28)).toBeLessThanOrEqual(4784)
  expect(answer.words[0]?.x).toBeCloseTo((83 * 3000) / sent.width, 5)

  for (const end of ['max_tokens', 'refusal', 'schema_enforcement_failed'])
    await expect(
      cite(scan, {
        find: '23.4',
        words: visionModel('no-key', async () => Response.json(reply(end))),
      }),
    ).rejects.toThrow(`The model stopped early: ${end}.`)
})

it.skipIf(process.platform === 'win32')(
  'starts Tesseract with the picture on its input',
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'purejsimage-example-'))
    try {
      const rows = [
        ['Fan', 83, 95, 66, 32],
        ['Power', 500, 95, 110, 32],
        ['High', 83, 178, 80, 40],
        ['23.4', 500, 178, 76, 32],
      ].map(([text, x, y, w, h], i) => [5, 1, 1, 1, i >> 1, i, x, y, w, h, 96.5, text].join('\t'))
      const program = `#!${process.execPath}
if (process.argv[2] === '--version') console.log('tesseract 9.8.7\\n leptonica')
else process.stdin.resume().on('end', () => console.log(${JSON.stringify(rows.join('\n'))}))
`
      await writeFile(join(folder, 'tesseract'), program)
      await chmod(join(folder, 'tesseract'), 0o755)
      vi.stubEnv('PATH', folder)
      const { found, citations } = await cite(scan, { find: '23.4', words: tesseract })
      expect(found).toBe('yes')
      expect(citations[0]?.notes.join()).toContain('tesseract 9.8.7 read these words')
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  },
)
