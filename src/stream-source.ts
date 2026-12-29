import { type AbortOptions, combineAbortSignals, throwIfAborted } from './abort.ts'
import { invalidInput, truncatedInput, unsupportedOperation } from './errors.ts'
import { positiveInteger } from './limits.ts'
import { type ImageSource, readLength } from './source.ts'

const windowBytes = 512 * 1024
const pageBytes = 256 * 1024
const defaultChunkBytes = 4 * 1024 * 1024

interface StreamOptions extends AbortOptions {
  /** Maximum backing store of one incoming chunk, including bytes outside its view. */
  readonly maxChunkBytes?: number
  /** Supply the conversion limit and recovery advice for a repeated read. */
  readonly replay?: (message: string) => never
  /** Called before locking the stream or allocating the windows. */
  readonly reserve?: (bytes: number) => void
}

export interface StreamSource extends ImageSource {
  readonly requiredBytes: number
  /** Check the length through EOF before closing the output. */
  finish(): Promise<void>
  /** Call this in finally, including when the consumer stops reading. */
  cancel(reason?: unknown): void
}

export function streamBytes(inputBytes: number, maxChunkBytes = defaultChunkBytes) {
  positiveInteger('inputBytes', inputBytes)
  positiveInteger('maxChunkBytes', maxChunkBytes)
  const crossing = inputBytes > 2 * windowBytes ? pageBytes : 0
  return positiveInteger(
    'Stream reservation',
    Math.min(inputBytes, 2 * windowBytes) + crossing + maxChunkBytes,
  )
}

// Establish the replay boundary before the decoder can open a sink. The
// codec still checks the tables, component IDs, scan parameters and entropy.
function scanStart(bytes: Uint8Array, replay: (why: string) => never) {
  if (bytes[0] !== 255 || bytes[1] !== 216) replay('A stream requires a baseline JPEG.')
  let components = 0
  for (let p = 2; p < bytes.length; ) {
    if (bytes[p] !== 255) throw invalidInput('Expected a JPEG marker before the first scan')
    while (bytes[p] === 255) p++
    const marker = bytes[p++]
    if (marker === 0xc2) replay('Progressive JPEG needs a repeatable input.')
    if (marker === 0xd9) throw truncatedInput('JPEG ended before the first scan')
    if (p + 2 > bytes.length) return
    const length = (bytes[p] ?? 0) * 256 + (bytes[p + 1] ?? 0)
    if (length < 2) throw invalidInput('Invalid JPEG segment length')
    if (p + length > bytes.length) return
    if (marker === 0xc0 && length >= 8) components = bytes[p + 7] ?? 0
    if (marker === 0xda) {
      if (!components || length < 3 || bytes[p + 2] !== components)
        replay('A stream requires a single baseline JPEG scan.')
      return p + length
    }
    p += length
  }
}

/** Read one baseline JPEG or a still WebP in order. For a Node stream pass Readable.toWeb(stream).
 * inputBytes is the exact byte count, including metadata and trailing bytes. */
export function streamSource(
  stream: ReadableStream<Uint8Array>,
  inputBytes: number,
  options: StreamOptions = {},
): StreamSource {
  const { signal, maxChunkBytes = defaultChunkBytes } = options
  function replay(why: string): never {
    const message = `${why} Pass the bytes, a file, or a source that can be read again.`
    if (options.replay) options.replay(message)
    throw unsupportedOperation(message)
  }
  if (stream.locked) throw invalidInput('The input stream is locked. Pass an unused stream.')
  let requiredBytes: number
  try {
    requiredBytes = streamBytes(inputBytes, maxChunkBytes)
    options.reserve?.(requiredBytes)
  } catch (error) {
    void stream.cancel(error).catch(() => {})
    throw error
  }
  const store = new Uint8Array(Math.min(inputBytes, 2 * windowBytes))
  const reader = stream.getReader()
  let crossing: Uint8Array | undefined
  let chunk: Uint8Array | undefined
  let used = 0
  let position = 0
  let entropy: number | undefined
  let webp = false
  let afterFF = false
  let ended = false
  let complete = false
  let released = false
  let busy = false

  const stop = () => cancel(signal?.reason)
  signal?.addEventListener('abort', stop, { once: true })
  if (signal?.aborted) stop()

  function cancel(reason?: unknown) {
    if (released) return
    released = true
    signal?.removeEventListener('abort', stop)
    chunk = undefined
    // A producer can delay or reject cancellation. Keep the lock, because releasing it can freeze
    // a worker in Safari and nobody can read the rest of the stream.
    void reader.cancel(reason).catch(() => {})
  }

  // A large chunk stays in its original store until its last byte is copied.
  // Never pull the next one while any part of the previous one is held.
  async function pull() {
    while (true) {
      const { done, value } = await reader.read()
      if (released) throw invalidInput('The JPEG stream was cancelled.')
      if (done) {
        if (position !== inputBytes)
          throw truncatedInput(
            `Stream ended at ${position} bytes. Check inputBytes (${inputBytes}).`,
          )
        return
      }
      if (!(value instanceof Uint8Array)) throw invalidInput('Pass a stream of Uint8Array chunks.')
      if (value.length > inputBytes - position)
        throw invalidInput('Stream exceeds inputBytes. Pass its exact length.')
      if (value.buffer.byteLength > maxChunkBytes || value.buffer.maxByteLength > maxChunkBytes)
        replay(`Stream chunk storage exceeds ${maxChunkBytes} bytes. Use smaller chunks.`)
      if (!value.length) continue
      chunk = value
      used = 0
      return
    }
  }

  const index = (offset: number) =>
    offset < windowBytes ? offset : windowBytes + (offset % windowBytes)

  function inspect(start: number, end: number) {
    // An unstuffed APP2 after SOS can change the color of rows already
    // emitted. Reject it even when the decoder tolerates damaged input.
    for (let i = start; i < end && !ended; i++) {
      const byte = store[i]
      if (
        afterFF &&
        byte !== 255 &&
        byte !== 0 &&
        byte !== undefined &&
        (byte < 0xd0 || byte > 0xd7)
      ) {
        if (byte === 0xd9) ended = true
        else if (byte === 0xe2) replay('A late JPEG color profile cannot be applied to a stream.')
        else replay('A stream requires one JPEG scan ending in EOI.')
      }
      afterFF = byte === 255
    }
  }

  async function fill(end: number) {
    while (position < end) {
      if (!chunk) await pull()
      if (!chunk) throw truncatedInput('The JPEG stream stopped early.')
      const at = index(position)
      const n = Math.min(end - position, chunk.length - used, store.length - at)
      if (n <= 0) throw invalidInput('The input chunk changed during a read.')
      if (n === 1) store[at] = chunk[used] ?? 0
      else store.set(chunk.subarray(used, used + n), at)
      if (!webp && entropy !== undefined) inspect(at, at + n)
      position += n
      used += n
      if (used === chunk.length) chunk = undefined
    }
  }

  async function read(offset: number, length: number, finish: boolean) {
    const count = readLength(inputBytes, offset, length)
    if (!count && !finish) return store.subarray(0, 0)
    if (entropy === undefined) {
      const pinned = Math.min(windowBytes, inputBytes)
      for (let goal = Math.min(4096, pinned); ; goal = Math.min(goal * 2, pinned)) {
        await fill(goal)
        // The managed WebP reader takes a complete snapshot in order.
        if (
          position >= 12 &&
          store[0] === 82 &&
          store[1] === 73 &&
          store[2] === 70 &&
          store[3] === 70 &&
          store[8] === 87 &&
          store[9] === 69 &&
          store[10] === 66 &&
          store[11] === 80
        ) {
          webp = true
          ended = true
          entropy = position
          break
        }
        entropy = scanStart(store.subarray(0, position), replay)
        if (entropy !== undefined) break
        if (goal === inputBytes) throw truncatedInput('JPEG header ended before the first scan.')
        if (goal === pinned) replay('JPEG headers exceed the pinned 512 KiB.')
      }
      inspect(entropy, position)
    }
    const end = finish ? inputBytes : offset + count
    if (
      !finish &&
      end > windowBytes &&
      Math.max(offset, windowBytes) < Math.max(position, end) - windowBytes
    )
      replay('The requested bytes are outside the JPEG stream window.')
    await fill(end)
    if (position === inputBytes && !released) {
      await pull()
      if (!ended) throw truncatedInput('The JPEG stream is missing its end marker.')
      complete = true
      cancel()
    }
    if (finish) return store.subarray(0, 0)
    const at = index(offset)
    if (at + count <= store.length) return store.subarray(at, at + count)
    if (count > pageBytes) replay('A read across the JPEG stream window exceeds 256 KiB.')
    crossing ??= new Uint8Array(pageBytes)
    const first = store.length - at
    crossing.set(store.subarray(at))
    crossing.set(store.subarray(windowBytes, windowBytes + count - first), first)
    return crossing.subarray(0, count)
  }

  async function access(offset: number, length: number, finish: boolean, request?: AbortSignal) {
    if (busy) replay('A JPEG stream cannot serve concurrent reads.')
    busy = true
    const active = combineAbortSignals(signal, request)
    const abort = () => cancel(active?.reason)
    if (request !== signal) request?.addEventListener('abort', abort, { once: true })
    try {
      throwIfAborted(active)
      if (released && !complete) throw invalidInput('The JPEG stream was cancelled.')
      const bytes = await read(offset, length, finish)
      throwIfAborted(active)
      return bytes
    } catch (error) {
      cancel(error)
      throwIfAborted(active)
      throw error
    } finally {
      request?.removeEventListener('abort', abort)
      busy = false
    }
  }
  return {
    size: inputBytes,
    requiredBytes,
    read: (offset, length, request) => access(offset, length, false, request?.signal),
    async finish() {
      await access(0, 0, true)
    },
    cancel,
  }
}
