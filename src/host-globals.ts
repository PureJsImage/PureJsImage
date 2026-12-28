import { ImageError, invalidInput } from './errors.ts'

export function missingGlobal(missing: string): never {
  throw new ImageError('UNSUPPORTED_OPERATION', `Provide ${missing}.`, { details: { missing } })
}

// The classes and objects of the host that some files need, such as AbortController or TextDecoder.
const hostNames = /\b(?:Abort|Blob|Compression|crypto|Decompression|Readable|Response|Text|URL)\w*/u

/**
 * Throw an error that names what this host lacks, when that is the reason behind `error`. Every
 * engine puts the name in the message of its ReferenceError. Call it before `error` leaves the
 * library or blames the file.
 */
export function checkHost(error: unknown) {
  let cause = error
  for (let depth = 0; depth < 9 && cause instanceof Error; depth++) {
    if (cause instanceof ImageError && cause.details?.missing) throw cause
    const missing = cause instanceof ReferenceError && hostNames.exec(cause.message)?.[0]
    if (missing) missingGlobal(missing)
    cause = cause.cause
  }
}

/** Check the host before a `try` whose `catch` blames the file. */
export function needsHost(...names: readonly string[]) {
  for (const name of names)
    if (typeof Reflect.get(globalThis, name) !== 'function') missingGlobal(name)
}

/** A host without the class has no such value, so bytes need neither class. */
export const isFile = (value: unknown): value is File =>
  typeof File === 'function' && value instanceof File
export const isUrl = (value: unknown): value is URL =>
  typeof URL === 'function' && value instanceof URL

// A complete entry puts JavaScript compression here. Keep it out of stream-inflate.ts, so the
// browser runtime loads no decompression code before a file needs it.
export const portable: {
  inflate: (
    missing: 'Blob' | 'DecompressionStream',
    ...args: Parameters<typeof import('./compression/inflate.ts').inflateBuffer>
  ) => Promise<void>
  png?: (input: AsyncIterable<Uint8Array>, maximum: number) => AsyncIterable<Uint8Array>
  deflate?: (onData: (chunk: Uint8Array) => Promise<void>) => import('./runtime.ts').DeflateEncoder
} = { inflate: missingGlobal }

/** File signatures below 128 are the same bytes in ASCII and UTF-8. */
export function asciiBytes(text: string) {
  return Uint8Array.from(text, (letter) => letter.charCodeAt(0))
}

const noDecoder = (): never => missingGlobal('TextDecoder')

/** Check the host before a reader catches errors in the text itself. */
export function decoderFor(...args: ConstructorParameters<typeof TextDecoder>) {
  return typeof TextDecoder === 'function' ? new TextDecoder(...args) : noDecoder()
}

/**
 * A reader can keep its decoder across calls. Importing the reader needs no host APIs, and the host
 * can add a missing one later.
 */
export function savedDecoder(...args: ConstructorParameters<typeof TextDecoder>) {
  return typeof TextDecoder === 'function'
    ? new TextDecoder(...args)
    : { decode: (bytes?: Uint8Array) => decoderFor(...args).decode(bytes) }
}

export function savedEncoder() {
  return typeof TextEncoder === 'function'
    ? new TextEncoder()
    : {
        encode(text: string) {
          needsHost('TextEncoder')
          return new TextEncoder().encode(text)
        },
      }
}

/** Short UTF-8 text without TextDecoder. Damaged text throws. */
export function utf8Text(bytes: Uint8Array) {
  let text = ''
  for (const byte of bytes) text += `%${byte.toString(16).padStart(2, '0')}`
  return decodeURIComponent(text).replace(/^\uFEFF/u, '')
}

/** Short big-endian UTF-16 text without its byte order mark. The answer is the one of TextDecoder. */
export function utf16Text(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i + 1 < bytes.length; i += 2)
    text += String.fromCharCode((bytes[i] ?? 0) * 256 + (bytes[i + 1] ?? 0))
  // Half of a letter at the end gives one replacement character.
  if (bytes.length % 2) text = `${text.replace(/[\ud800-\udbff]$/u, '')}\ufffd`
  return text.replace(/\p{Cs}/gu, '\ufffd')
}

export function headerText(bytes: Uint8Array, reason: string, encoding = 'utf-8') {
  const decoder = decoderFor(encoding, { fatal: true })
  try {
    return decoder.decode(bytes)
  } catch {
    throw invalidInput(reason)
  }
}
