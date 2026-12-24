// Ask a question about a PDF and see the place that the answer comes from.
// Run `node examples/ask-pdf.ts` and open the address that it prints.
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { buffer } from 'node:stream/consumers'
import { pathToFileURL } from 'node:url'
import { imageTools } from '@purejsimage/ai-sdk'
import { generateText, isStepCount, type LanguageModel } from 'ai'
import { demoModel } from './demo-model.ts'
import { pdf } from './files.ts'

const sample = pdf([
  ['Test report', 'The measurements are on the next page.'],
  ['Quantity                    Result', 'Measured output power  23.41 dBm', 'Limit  30.00 dBm'],
])

/** Answer a form with a `question` and a `file`. The picture comes from the tool, not the model. */
export async function answer(form: FormData, model: LanguageModel, signal: AbortSignal) {
  const question = form.get('question')
  const upload = form.get('file')
  const file = upload instanceof File && upload.size ? upload : new File([sample], 'report.pdf')
  const { text, steps } = await generateText({
    model,
    tools: imageTools({ files: { [file.name]: file } }),
    stopWhen: isStepCount(8),
    abortSignal: signal,
    instructions:
      'Answer from the file. Name the page and quote the line. Look at the picture before you quote a number. Say so when the file has no answer.',
    prompt: `File: ${file.name}\n\n${typeof question === 'string' ? question : ''}`,
  })
  const results = steps.flatMap((step) => step.staticToolResults)
  return {
    answer: text,
    looks: results.map(({ input, output }) => ({ input, ...output })),
  }
}

export function startServer(model: LanguageModel, port = 0) {
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'POST') {
        const page = await readFile(new URL('ask-pdf.html', import.meta.url))
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)
        return
      }
      const stop = new AbortController()
      response.on('close', () => stop.abort())
      const form = await new Response(await buffer(request), {
        headers: { 'content-type': request.headers['content-type'] ?? '' },
      }).formData()
      const body = JSON.stringify(await answer(form, model, stop.signal))
      response.writeHead(200, { 'content-type': 'application/json' }).end(body)
    } catch (error) {
      console.error(error)
      response.writeHead(500).end('The question could not be answered. See the terminal.')
    }
  })
  return new Promise<{ url: string; server: typeof server }>((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      const used = typeof address === 'object' && address ? address.port : port
      resolve({ url: `http://127.0.0.1:${used}/`, server })
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Set MODEL to a model of the AI Gateway, such as anthropic/claude-sonnet-5, or import a provider.
  const { MODEL } = process.env
  const { url } = await startServer(MODEL || demoModel(), Number(process.env.PORT ?? 3000))
  console.log(
    `${url} with ${MODEL || 'a demo model. It only finds the words in quotes. Set MODEL to ask a real one'}.`,
  )
}
