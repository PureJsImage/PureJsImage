import type { File } from '../readers/pdf/file.ts'
import { bad, bound, type Value } from '../readers/pdf/syntax.ts'
import type { Room } from './path.ts'

export function replacement(bytes: Uint8Array) {
  bound(bytes.length <= 8192)
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes)
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
    return new TextDecoder().decode(bytes)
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
