import { ImageError, invalidInput } from './errors.ts'

export function missingGlobal(missing: string): never {
  throw new ImageError('UNSUPPORTED_OPERATION', `Provide ${missing}.`, { details: { missing } })
}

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
