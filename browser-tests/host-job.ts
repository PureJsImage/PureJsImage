import { pngCodec } from 'purejsimage/codecs/png'
import { openPdfPages } from 'purejsimage/pdf-pages'
import { createConvert } from 'purejsimage/tools'

async function run(input: Uint8Array, port: MessagePort) {
  const pdf = await openPdfPages(input)
  const stop = new AbortController()
  const reason = Error('Stop drawing')
  try {
    const pending = pdf.draw(1, { width: 80, signal: stop.signal })
    stop.abort(reason)
    const cancelled: unknown = await pending.catch((error: unknown) => error)
    if (cancelled !== reason) throw Error('Lost the cancellation reason')
    const refused: unknown = await pdf
      .draw(1, { width: 800, limits: { maxWorkingBytes: 1024 } })
      .catch((error: unknown) => error)
    if (
      !refused ||
      typeof refused !== 'object' ||
      !('code' in refused) ||
      refused.code !== 'LIMIT_EXCEEDED'
    )
      throw Error('Expected a memory refusal')
    const page = await pdf.draw(1, { width: 80 })
    const { bytes } = await createConvert({ codecs: [pngCodec] })(page, { format: 'png' })
    port.postMessage(bytes, [bytes.buffer])
    if (bytes.byteLength !== 0) throw Error('Output still attached')
  } finally {
    pdf.close()
  }
  const closed: unknown = await pdf.draw(1).catch((error: unknown) => error)
  if (
    !closed ||
    typeof closed !== 'object' ||
    !('code' in closed) ||
    closed.code !== 'INVALID_INPUT'
  )
    throw Error('Page still open')
}

addEventListener(
  'message',
  ({ data, origin, ports: [port] }: MessageEvent<unknown>) => {
    // Messages of the page that made this worker have no origin.
    if (origin && origin !== globalThis.origin) return
    if (!(data instanceof Uint8Array) || !port) return
    run(data, port)
      .then(
        () => port.postMessage('closed'),
        (error: unknown) => port.postMessage(String(error)),
      )
      .finally(() => port.close())
  },
  { once: true },
)
