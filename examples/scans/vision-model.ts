// Find a value in a scanned PDF. A vision model reads the words. This sends pictures of the pages to
// the service of the model.
//   ANTHROPIC_API_KEY=... node vision-model.ts scan.pdf 23.4
// With the SDK of the service, replace `fetch` by its call. This example needs no package for it.
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'
import { cite, type PageToRead, type ReadWord } from 'purejsimage/cite'

const model = 'claude-opus-5-6'
/** This model takes pictures up to 2576 pixels wide and high, and about 3.7 million pixels. */
const size = { width: 2576, height: 2576, fit: 'inside', maxPixels: 3_600_000 } as const
const prompt = `Copy all text of this page exactly as it is printed. Give one entry for each group of
words on one line, such as one cell of a table. Never join two cells, and never correct a number. Give
the box around the letters in pixels of this picture: x and y of the upper left corner, width and height.`

const number = { type: 'integer' }
const entry = {
  type: 'object',
  properties: { text: { type: 'string' }, x: number, y: number, width: number, height: number },
  required: ['text', 'x', 'y', 'width', 'height'],
  additionalProperties: false,
}
const schema = {
  type: 'object',
  properties: { words: { type: 'array', items: entry } },
  required: ['words'],
  additionalProperties: false,
}

/** Only the fields that are used here. The words are checked by `cite`. */
interface Reply {
  readonly stop_reason: string
  readonly content: readonly { readonly type: string; readonly text?: string }[]
}

export const visionModel =
  (key: string, send: typeof fetch = fetch) =>
  async ({ bytes, width, signal }: PageToRead) => {
    // A model makes a large picture smaller, and its boxes then count in the smaller one.
    const small = await convert(bytes, { format: 'png', ...size })
    const image = {
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: Buffer.from(small.bytes).toString('base64'),
      },
      // Get an error, not wrong places, if the picture is still too large.
      transformations: { oversized_image: 'error' },
    }
    const response = await send('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2026-10-21',
      },
      body: JSON.stringify({
        model,
        max_tokens: 32_000,
        output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
        messages: [{ role: 'user', content: [image, { type: 'text', text: prompt }] }],
      }),
      signal,
    })
    if (!response.ok) throw new Error(`The model answered ${response.status}.`)
    const { stop_reason: end, content }: Reply = await response.json()
    // A page that was cut off or refused would look like a page with fewer words.
    if (end !== 'end_turn') throw new Error(`The model stopped early: ${end}.`)
    const text = content.findLast((block) => block.type === 'text')?.text ?? ''
    const { words }: { words: readonly ReadWord[] } = JSON.parse(text)
    const scale = width / small.width
    return {
      by: model,
      words: words.map(({ text, x, y, width, height }) => ({
        text,
        x: x * scale,
        y: y * scale,
        width: width * scale,
        height: height * scale,
      })),
    }
  }

const [file, find] = process.argv.slice(2)
const key = process.env.ANTHROPIC_API_KEY
if (import.meta.main && file && find && key) {
  const { found, reason, citations, picture } = await cite(file, { find, words: visionModel(key) })
  console.log(found, reason, citations[0]?.notes ?? [])
  if (picture) await writeFile('evidence.png', picture.bytes)
}
