import { missingGlobal, utf8Text } from '../host-globals.ts'
import type { File } from '../readers/pdf/file.ts'
import { bad, bound, type Value } from '../readers/pdf/syntax.ts'
import type { Room } from './path.ts'

// A string has 8 KiB at most, so this loop is fast enough and the host needs no TextDecoder.
function utf16(bytes: Uint8Array) {
  let text = ''
  for (let i = 2; i + 1 < bytes.length; i += 2)
    text += String.fromCharCode((bytes[i] ?? 0) * 256 + (bytes[i + 1] ?? 0))
  // Half of a letter at the end gives one replacement character, as in TextDecoder.
  if (bytes.length % 2) text = `${text.replace(/[\ud800-\udbff]$/u, '')}\ufffd`
  return text.replace(/\p{Cs}/gu, '\ufffd')
}

function utf8(bytes: Uint8Array) {
  if (typeof TextDecoder === 'function') return new TextDecoder().decode(bytes)
  try {
    return utf8Text(bytes)
  } catch {
    // Only the decoder of the host can replace the damaged letters.
    missingGlobal('TextDecoder')
  }
}

export function replacement(bytes: Uint8Array) {
  bound(bytes.length <= 8192)
  if (bytes[0] === 254 && bytes[1] === 255) return utf16(bytes)
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return utf8(bytes)
  // PDFDocEncoding differs from Latin-1 at these positions.
  let text = ''
  for (const c of bytes) {
    text +=
      (c >= 128 ? '•†‡…\u2014–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž�€'[c - 128] : '˘ˇˆ˙˝˛˚˜'[c - 24]) ??
      String.fromCharCode(c)
  }
  return text
}

export async function stringValue(page: { file: File; room: Room }, v: Value | undefined) {
  const value = page.file.get(v)
  if (value === null) return ''
  if (!(value instanceof Uint8Array)) bad()
  if (value.length > 8192) bad()
  page.room.take(32 + 8 * value.length)
  return replacement(await page.file.string(value))
}
