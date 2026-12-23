import { crc32 } from '../../codecs/crc32.ts'
import type { Program } from '../../programs/types.ts'

const headerEnd = 33

/** Put the program into the PNG as text, so that the picture can give it back. */
export function withProgram(png: Uint8Array, program: Program): Uint8Array {
  // The keyword ends with one zero byte. Four more mean: not packed, no language, no translation.
  const text = new TextEncoder().encode(`purejsimage-program\0\0\0\0\0${JSON.stringify(program)}`)
  const chunk = new Uint8Array(text.length + 12)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, text.length)
  chunk.set(new TextEncoder().encode('iTXt'), 4)
  chunk.set(text, 8)
  view.setUint32(text.length + 8, crc32(chunk.subarray(4, text.length + 8)))
  const bytes = new Uint8Array(png.length + chunk.length)
  bytes.set(png.subarray(0, headerEnd))
  bytes.set(chunk, headerEnd)
  bytes.set(png.subarray(headerEnd), headerEnd + chunk.length)
  return bytes
}
