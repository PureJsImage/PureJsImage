import { ImageError, invalidInput } from './errors.ts'

// Every page downloads this file first, so keep it small.

export function missingGlobal(missing: string, cause?: ReferenceError): never {
  throw new ImageError('UNSUPPORTED_OPERATION', `Provide ${missing}.`, {
    cause,
    details: { missing },
  })
}

type HostName =
  | 'AbortController'
  | 'CompressionStream'
  | 'ReadableStream'
  | 'TextDecoder'
  | 'TextEncoder'
  | 'URL'

/** A class of the host, or an error that names it. */
export const hostClass = <T extends HostName>(name: T): (typeof globalThis)[T] =>
  globalThis[name] ?? missingGlobal(name)

/**
 * Pass on an error that names a missing class. Readers call it before they go on without a damaged
 * part of a file.
 */
export function throwMissing(error: unknown) {
  if (error instanceof ImageError && error.details?.missing) throw error
}

// The classes and objects of the host that some files need.
const hostNames =
  /\b(?:Abort(?:Controller|Signal)|Blob|crypto|File|ReadableStream|Response|Text(?:De|En)coder|URL|CompressionStream|DecompressionStream)\b/u

/**
 * Throw an error that names what this host lacks, when that is the reason behind `error`. Every
 * engine puts the name in the message of its ReferenceError. Call it before `error` leaves the
 * library or blames the file.
 */
export function checkHost(error: unknown) {
  let cause = error
  for (let depth = 0; depth < 9 && cause instanceof Error; depth++) {
    throwMissing(cause)
    if (cause instanceof ReferenceError) {
      const missing = hostNames.exec(cause.message)?.[0]
      // A function of the caller can fail with the same words on a complete host.
      if (missing && Reflect.get(globalThis, missing) === undefined) missingGlobal(missing, cause)
    }
    cause = cause.cause
  }
}

/** Check the host before a `try` whose `catch` blames the file. */
export function needsHost(...names: readonly HostName[]) {
  for (const name of names) hostClass(name)
}

/** A host without the class has no such value. */
export const isFile = (value: unknown): value is File =>
  typeof File === 'function' && value instanceof File
export const isUrl = (value: unknown): value is URL =>
  typeof URL === 'function' && value instanceof URL

/** Check the host before a reader catches errors in the text itself. */
export function decoderFor(...args: ConstructorParameters<typeof TextDecoder>) {
  return new (hostClass('TextDecoder'))(...args)
}

// A complete entry puts JavaScript compression here. Keep it out of stream-inflate.ts, so the
// browser runtime loads no decompression code before a file needs it.
export const portable: {
  inflate: (
    missing: 'Blob' | 'DecompressionStream' | 'ReadableStream',
    ...args: Parameters<typeof import('./compression/inflate.ts').inflateBuffer>
  ) => Promise<void>
  png?: (input: AsyncIterable<Uint8Array>, maximum: number) => AsyncIterable<Uint8Array>
  deflate?: (onData: (chunk: Uint8Array) => Promise<void>) => import('./runtime.ts').DeflateEncoder
} = { inflate: (missing) => missingGlobal(missing) }

/** File signatures below 128 are the same bytes in ASCII and UTF-8. */
export function asciiBytes(text: string) {
  return Uint8Array.from(text, (letter) => letter.charCodeAt(0))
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
        encode: (text: string) => new (hostClass('TextEncoder'))().encode(text),
      }
}

export function headerText(bytes: Uint8Array, reason: string, encoding = 'utf-8') {
  const decoder = decoderFor(encoding, { fatal: true })
  try {
    return decoder.decode(bytes)
  } catch {
    throw invalidInput(reason)
  }
}
