import { unsupportedOperation } from '../../errors.ts'
import type { ImageLimits } from '../../limits.ts'
import { ascii, bad, bound } from './syntax.ts'

// A PDF can specify the color space separately from a single JPEG 2000 codestream.
export function codestream(b: Uint8Array) {
  if (b[0] === 255 && b[1] === 79) return b
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let result: Uint8Array | undefined
  let count = 0
  for (let at = 0; at < b.length; ) {
    bound(++count < 128)
    if (at + 8 > b.length) bad()
    const n = view.getUint32(at) || b.length - at
    const type = ascii(b, at + 4, at + 8)
    if (n < 8 || at + n > b.length) bad()
    if (type === 'jp2c') {
      if (result)
        throw unsupportedOperation('Use a PDF program for multiple JPEG 2000 codestreams.')
      result = b.subarray(at + 8, at + n)
    } else if (type === 'jp2h') {
      if (
        n !== 45 ||
        ascii(b, at + 12, at + 16) !== 'ihdr' ||
        ascii(b, at + 34, at + 38) !== 'colr'
      )
        bad()
    } else if (!['jP  ', 'ftyp', 'rreq', 'free', 'xml ', 'uuid'].includes(type)) bad()
    at += n
  }
  return result ?? bad()
}
export async function cmykJpx(
  data: Uint8Array,
  width: number,
  height: number,
  limits: ImageLimits,
) {
  const { parseCodestream } = await import('../../codecs/jpeg2000-packets.ts')
  const { componentValueAt, nativeGraySample, reconstructTile } = await import(
    '../../codecs/jpeg2000-decode.ts'
  )
  const b = codestream(data)
  const parsed = parseCodestream(b, limits)
  const { xOrigin, yOrigin, xSize, ySize, components } = parsed.size
  if (xSize - xOrigin !== width || ySize - yOrigin !== height || components.length !== 4) bad()
  bound(width * height <= 3000000)
  const result = new Uint8Array(width * height * 4)
  for (const tile of parsed.tiles) {
    const block = reconstructTile(b, parsed, tile, 1)
    if (tile.style.transformComponents) {
      const [l, u, v] = block.components
      if (
        !l ||
        !u ||
        !v ||
        l.values.length !== u.values.length ||
        l.values.length !== v.values.length
      )
        bad()
      // The transform covers only C, M and Y. The fourth component stores black.
      if (!tile.style.reversible) {
        for (let j = 0; j < l.values.length; j++) {
          const light = l.values[j] ?? 0,
            cb = u.values[j] ?? 0,
            cr = v.values[j] ?? 0
          l.values[j] = light + 1.402 * cr
          u.values[j] = light - 0.34413 * cb - 0.71414 * cr
          v.values[j] = light + 1.772 * cb
        }
      } else {
        for (let j = 0; j < l.values.length; j++) {
          const cb = u.values[j] ?? 0,
            cr = v.values[j] ?? 0
          const green = (l.values[j] ?? 0) - Math.floor((cb + cr) / 4)
          l.values[j] = green + cr
          u.values[j] = green
          v.values[j] = green + cb
        }
      }
    }
    for (const [i, spec] of components.entries()) {
      const plane = block.components[i] ?? bad()
      if (spec.precision !== 8 || spec.signed)
        throw unsupportedOperation('CMYK JPEG 2000 needs unsigned 8 bit samples.')
      for (let y = Math.max(yOrigin, tile.y0); y < Math.min(ySize, tile.y1); y++) {
        let at = ((y - yOrigin) * width + Math.max(xOrigin, tile.x0) - xOrigin) * 4 + i
        for (let x = Math.max(xOrigin, tile.x0); x < Math.min(xSize, tile.x1); x++, at += 4)
          result[at] = nativeGraySample(componentValueAt(plane, spec, x, y), spec)
      }
    }
  }
  return { width, height, result, count: 4 }
}
