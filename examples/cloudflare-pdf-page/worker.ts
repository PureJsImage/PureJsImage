import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { openPdfPages } from 'purejsimage/pdf-pages'
import { createConvert } from 'purejsimage/tools'

const convert = createConvert({ codecs: [jpegCodec, pngCodec] })

// An isolate has 128 MB. The file, the decoders of its pictures and the output need memory on top
// of maxWorkingBytes, which counts the paths, the fonts and the pictures of the page.
const maxInputBytes = 12_000_000
const maxWorkingBytes = 32 * 1024 * 1024
const maxWidth = 1200
const maxUploadMs = 30_000

// Requests in one isolate share its memory, so read and draw one page at a time. Each turn has an
// end in case a request stops without its finally block. The upload and the CPU limit in
// wrangler.jsonc end before it.
let turn = { until: 0 }

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return new Response('Send a PDF with POST', { status: 405, headers: { Allow: 'POST' } })
    }
    const { searchParams } = new URL(request.url)
    const page = Number(searchParams.get('page') ?? 1)
    const width = Number(searchParams.get('width') ?? 800)
    const format = searchParams.get('format') ?? 'png'
    if (!Number.isSafeInteger(page) || page < 1) return refuse(400, 'page must be 1 or more')
    if (!Number.isSafeInteger(width) || width < 1 || width > maxWidth) {
      return refuse(400, `width must be from 1 to ${maxWidth}`)
    }
    if (format !== 'png' && format !== 'jpeg') return refuse(400, 'format must be png or jpeg')

    const length = Number(request.headers.get('Content-Length') ?? Number.NaN)
    if (!request.body || !Number.isSafeInteger(length)) {
      return refuse(411, 'Send the PDF with a Content-Length')
    }
    if (length > maxInputBytes) return refuse(413, `Send at most ${maxInputBytes} bytes`)

    if (Date.now() < turn.until) {
      return new Response('Busy with another page', {
        status: 503,
        headers: { 'Retry-After': '2' },
      })
    }
    const mine = { until: Date.now() + 2 * maxUploadMs }
    turn = mine
    try {
      const pdf = await read(request.body, length)
      if (!pdf) return refuse(400, 'The upload is incomplete or took too long')
      mine.until = Date.now() + 60_000
      return await draw(pdf, page, width, format)
    } finally {
      mine.until = 0
    }
  },
}

function refuse(status: number, message: string) {
  return new Response(message, { status })
}

async function read(body: ReadableStream<Uint8Array>, length: number) {
  const bytes = new Uint8Array(length)
  const reader = body.getReader()
  let used = 0
  const late = Promise.withResolvers<undefined>()
  const timer = setTimeout(() => late.resolve(undefined), maxUploadMs)
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), late.promise])
      if (!part) return undefined
      if (part.done) return used === length ? bytes : undefined
      if (used + part.value.length > length) return undefined
      bytes.set(part.value, used)
      used += part.value.length
    }
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    reader.cancel().catch(() => {})
  }
}

async function draw(pdf: Uint8Array, number: number, width: number, format: 'png' | 'jpeg') {
  try {
    const paper = await openPdfPages(pdf, { limits: { maxInputBytes, maxWorkingBytes } })
    const page = await paper.draw(number, { width })
    paper.close()
    const { bytes } = await convert(page, { format })
    // Notes name what can look different, such as a font that is not in the file.
    const notes = page.notes.slice(0, 20).map(({ kind, count }) => `${kind} (${count})`)
    return new Response(bytes.slice(), {
      headers: {
        'Content-Type': `image/${format}`,
        'X-Pages': String(paper.pages.length),
        'X-Notes': encodeURIComponent(notes.join('; ').toWellFormed()),
      },
    })
  } catch (error) {
    if (!(error instanceof Error && 'code' in error)) return refuse(500, 'Drawing failed')
    return error.code === 'LIMIT_EXCEEDED'
      ? refuse(413, `Page ${number} needs more memory or work than this Worker allows`)
      : refuse(422, error.message)
  }
}
