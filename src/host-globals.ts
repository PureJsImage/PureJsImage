import { ImageError, invalidInput } from './errors.ts'

export function missingGlobal(missing: string): never {
  throw new ImageError('UNSUPPORTED_OPERATION', `Provide ${missing}.`, { details: { missing } })
}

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

/** A reader can keep its decoder across calls. Importing the reader needs no host APIs. */
export function savedDecoder(...args: ConstructorParameters<typeof TextDecoder>) {
  return typeof TextDecoder === 'function' ? new TextDecoder(...args) : { decode: noDecoder }
}

export function savedEncoder() {
  return typeof TextEncoder === 'function'
    ? new TextEncoder()
    : { encode: (): never => missingGlobal('TextEncoder') }
}

export function headerText(bytes: Uint8Array, reason: string, encoding = 'utf-8') {
  const decoder = decoderFor(encoding, { fatal: true })
  try {
    return decoder.decode(bytes)
  } catch {
    throw invalidInput(reason)
  }
}
