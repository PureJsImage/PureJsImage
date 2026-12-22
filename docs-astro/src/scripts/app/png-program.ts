// A picture of the steps carries its program in a text chunk of the PNG.
import { parseShared, type Shared } from './link.ts'

const keyword = 'purejsimage-program'
const mostBytes = 524_288

/** The program in a PNG, or nothing. Only the first bytes are read. */
export async function programIn(file: Blob): Promise<Shared | undefined> {
  const bytes = new Uint8Array(await file.slice(0, mostBytes).arrayBuffer())
  const view = new DataView(bytes.buffer)
  if (bytes.length < 16 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a)
    return undefined
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at)
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    const end = at + 8 + length
    // The text stands before the pixels.
    if (type === 'IDAT' || end > bytes.length) return undefined
    const data = bytes.subarray(at + 8, end)
    if (type === 'iTXt' && data.length > keyword.length + 5) {
      const key = String.fromCharCode(...data.subarray(0, keyword.length))
      // Not packed, and without a language or a translated keyword.
      const plain = data.subarray(keyword.length, keyword.length + 5).every((byte) => byte === 0)
      if (key === keyword && plain)
        return parseShared(new TextDecoder().decode(data.subarray(keyword.length + 5)))
    }
    at = end + 4
  }
  return undefined
}
