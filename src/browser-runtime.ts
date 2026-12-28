import { unsupportedOperation } from './errors.ts'
import type {
  DeflateEncoder,
  DeflateOptions,
  ImageRuntime,
  TemporaryStoreOptions,
} from './runtime.ts'
import { cancelReader } from './stream-cancel.ts'

class BrowserDeflateEncoder implements DeflateEncoder {
  readonly #writer: WritableStreamDefaultWriter<BufferSource>
  readonly #completion: Promise<void>
  #finished = false

  constructor(onData: (chunk: Uint8Array) => Promise<void>) {
    const stream = new CompressionStream('deflate')
    this.#writer = stream.writable.getWriter()
    const reader = stream.readable.getReader()
    this.#completion = (async () => {
      while (true) {
        const result = await reader.read()
        if (result.done) return
        await onData(result.value)
      }
    })()
    // A failed sink stops draining the readable. Cancel it to unblock the
    // producer even if the failure happens before finish() is called.
    void this.#completion.catch((error: unknown) => cancelReader(reader, error))
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.#finished) throw new Error('Deflate encoder is already finished')
    await this.#writer.write(Uint8Array.from(data))
  }

  async finish(): Promise<void> {
    if (this.#finished) throw new Error('Deflate encoder is already finished')
    this.#finished = true
    // A cancelled stream may reject close() with a generic TypeError.
    await Promise.all([this.#completion, this.#writer.close()])
  }

  async abort(reason: unknown): Promise<void> {
    this.#finished = true
    try {
      await this.#writer.abort(reason)
    } catch {
      // The pipeline reports the original operation failure.
    }
    try {
      await this.#completion
    } catch {
      // The pipeline reports the original operation failure.
    }
  }
}

const validateBrowserDeflateOptions = (options: DeflateOptions): void => {
  if (options.level !== 6) {
    throw unsupportedOperation(
      'Browser Deflate compression supports the default compressionLevel (6) only',
    )
  }
}

export const browserRuntime: ImageRuntime = Object.freeze({
  availableParallelism: (): number =>
    typeof Worker === 'function' && typeof navigator !== 'undefined'
      ? navigator.hardwareConcurrency || 1
      : 1,
  async createJpegXlWorker() {
    if (typeof Worker !== 'function') return undefined
    try {
      const { connectJpegXlWorker } = await import('./jpegxl-worker.ts')
      const worker = new Worker(new URL('./browser-jpegxl-worker.js', import.meta.url), {
        type: 'module',
      })
      return connectJpegXlWorker(
        (reply, fail) => {
          worker.onmessage = (event: MessageEvent<unknown>) => reply(event.data)
          worker.onmessageerror = fail
          worker.onerror = (event) => {
            event.preventDefault()
            fail()
          }
        },
        (job, transfer) => worker.postMessage(job, transfer),
        async () => worker.terminate(),
      )
    } catch {
      return undefined
    }
  },
  // Few images need it, so the first page does not load it.
  createTemporaryStore: async (options: TemporaryStoreOptions) =>
    (await import('./browser-temporary-store.ts')).createTemporaryStore(options),
  createDeflateEncoder(
    options: DeflateOptions,
    onData: (chunk: Uint8Array) => Promise<void>,
  ): DeflateEncoder {
    validateBrowserDeflateOptions(options)
    if (typeof CompressionStream === 'function') return new BrowserDeflateEncoder(onData)
    const ready = import('./compression/deflate.ts').then((m) => m.createDeflateEncoder(onData))
    return {
      write: async (data) => (await ready).write(data),
      finish: async () => (await ready).finish(),
      abort: async (reason) => (await ready).abort(reason),
    }
  },
  async deflate(data: Uint8Array, options: DeflateOptions): Promise<Uint8Array> {
    validateBrowserDeflateOptions(options)
    if (typeof CompressionStream !== 'function')
      return (await import('./compression/deflate.ts')).zlibDeflate(data)
    const chunks: Uint8Array[] = []
    let length = 0
    const encoder = new BrowserDeflateEncoder(async (chunk) => {
      const owned = Uint8Array.from(chunk)
      chunks.push(owned)
      length += owned.byteLength
    })
    await encoder.write(data)
    await encoder.finish()
    const output = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
      output.set(chunk, offset)
      offset += chunk.byteLength
    }
    return output
  },
})
