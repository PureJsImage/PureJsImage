import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { imageTools, type LookOutput } from '@purejsimage/ai-sdk'
import { imageTools as folderTools } from '@purejsimage/ai-sdk/node'
import {
  convertToModelMessages,
  generateText,
  isStepCount,
  simulateReadableStream,
  streamText,
  type UIMessage,
} from 'ai'
import { MockLanguageModelV4 } from 'ai/test'

/** A PDF of one page with one line of text. */
function pdf(line: string) {
  const text = `BT /F1 18 Tf 72 700 Td (${line}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [4 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ]
  let file = '%PDF-1.4\n'
  let table = `xref\n0 6\n0000000000 65535 f \n`
  for (const [i, object] of objects.entries()) {
    table += `${String(file.length).padStart(10, '0')} 00000 n \n`
    file += `${i + 1} 0 obj\n${object}\nendobj\n`
  }
  const end = `trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`
  return new TextEncoder().encode(file + table + end)
}

const report = pdf('Measured output power 23.41 dBm')
const folder = await mkdtemp(join(tmpdir(), 'purejsimage-ai-sdk-'))
after(() => rm(folder, { recursive: true, force: true }))
await writeFile(join(folder, 'report.pdf'), report)

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}
const answer = 'The report says 23.41 dBm.'
const call = {
  type: 'tool-call',
  toolCallId: 'one',
  toolName: 'purejsimage_look',
  input: JSON.stringify({ path: 'report.pdf', find: 'output power' }),
} as const

type Prompt = MockLanguageModelV4['doGenerateCalls'][number]['prompt']

/** The text and the picture that the model gets from the tool. */
function shown(prompt: Prompt | undefined) {
  const results = prompt?.flatMap((message) =>
    message.role === 'tool'
      ? message.content.flatMap((part) => (part.type === 'tool-result' ? [part.output] : []))
      : [],
  )
  assert.equal(results?.length, 1)
  const [output] = results
  assert(output?.type === 'content')
  const [text, picture] = output.value
  assert(text?.type === 'text' && picture?.type === 'file' && picture.data.type === 'data')
  assert.equal(picture.mediaType, 'image/png')
  const { data } = picture.data
  assert(typeof data === 'string')
  // The first bytes of a PNG, then its width.
  const png = Buffer.from(data, 'base64')
  assert.equal(png.toString('latin1', 1, 4), 'PNG')
  assert.equal(png.readUInt32BE(16), 952)
  return text.text
}

test('generateText gets a page of a PDF from a folder', async () => {
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt, tools }) => {
      assert.deepEqual(
        tools?.map(({ name }) => name),
        ['purejsimage_look'],
      )
      const first = prompt.at(-1)?.role === 'user'
      return {
        content: [first ? call : { type: 'text', text: answer }],
        finishReason: { unified: first ? 'tool-calls' : 'stop', raw: undefined },
        usage,
        warnings: [],
      }
    },
  })
  const { text } = await generateText({
    model,
    tools: folderTools({ folder }),
    stopWhen: isStepCount(5),
    prompt: 'What is the output power in report.pdf?',
  })
  assert.equal(text, answer)
  assert.match(shown(model.doGenerateCalls[1]?.prompt), /"Measured output power 23\.41 dBm"/)
})

test('streamText gets a page of a PDF from memory, and a stored chat keeps the picture', async () => {
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const first = prompt.at(-1)?.role === 'user'
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            ...(first
              ? [call]
              : ([
                  { type: 'text-start', id: '1' },
                  { type: 'text-delta', id: '1', delta: answer },
                  { type: 'text-end', id: '1' },
                ] as const)),
            {
              type: 'finish',
              finishReason: { unified: first ? 'tool-calls' : 'stop', raw: undefined },
              usage,
            },
          ],
        }),
      }
    },
  })
  const tools = imageTools({ files: { 'report.pdf': new Blob([report]) } })
  const result = streamText({
    model,
    tools,
    stopWhen: isStepCount(5),
    prompt: 'What is the output power in report.pdf?',
  })
  let text = ''
  for await (const part of result.textStream) text += part
  assert.equal(text, answer)
  assert.match(shown(model.doStreamCalls[1]?.prompt), /23\.41 dBm/)

  // An app stores the chat as JSON and sends it again with the next question.
  const [step] = await result.steps
  const output: LookOutput | undefined = step?.staticToolResults[0]?.output
  assert(output?.picture)
  const chat: UIMessage[] = JSON.parse(
    JSON.stringify([
      {
        id: '1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-purejsimage_look',
            toolCallId: 'one',
            state: 'output-available',
            input: { path: 'report.pdf' },
            output,
          },
        ],
      },
    ]),
  )
  const messages = await convertToModelMessages(chat, { tools })
  const again = messages.flatMap((message) =>
    message.role === 'tool'
      ? message.content.flatMap((part) => (part.type === 'tool-result' ? [part.output] : []))
      : [],
  )
  assert.equal(again[0]?.type, 'content')
  assert.deepEqual(again[0]?.type === 'content' ? again[0].value.map(({ type }) => type) : [], [
    'text',
    'file',
  ])
})

test('an abort stops the tool', async () => {
  const stop = new AbortController()
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [call],
      finishReason: { unified: 'tool-calls', raw: undefined },
      usage,
      warnings: [],
    }),
  })
  const files = async () => {
    stop.abort(new Error('The person pressed stop'))
    return new Promise<never>(() => {})
  }
  await assert.rejects(
    generateText({
      model,
      tools: imageTools({ files }),
      stopWhen: isStepCount(5),
      abortSignal: stop.signal,
      prompt: 'Look at report.pdf',
    }),
    /pressed stop|abort/i,
  )
  assert.equal(model.doGenerateCalls.length, 1)
})
