import { unsupportedOperation } from '../../errors.ts'
import type { ImageLimits } from '../../limits.ts'
import { inTurns, type Turns } from '../../turns.ts'
import { ascii, bad, bound } from './syntax.ts'

function box(b: Uint8Array, view: DataView, at: number, end: number): [string, number] {
  if (at + 8 > end) bad()
  const n = view.getUint32(at) || end - at
  if (n < 8 || at + n > end) bad()
  return [ascii(b, at + 4, at + 8), n]
}

// A PDF can specify the color space separately from a single JPEG 2000 codestream.
export function codestream(b: Uint8Array, palette?: Uint8Array) {
  if (b[0] === 255 && b[1] === 79) return b
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let result: Uint8Array | undefined
  let header = false
  let count = 0
  for (let at = 0; at < b.length; ) {
    bound(++count < 128)
    const [type, n] = box(b, view, at, b.length)
    if (type === 'jp2c') {
      if (result)
        throw unsupportedOperation('Use a PDF program for multiple JPEG 2000 codestreams.')
      result = b.subarray(at + 8, at + n)
    } else if (type === 'jp2h') {
      if (header) bad()
      header = true
      let table = false,
        mapping = false
      for (let part = at + 8; part < at + n; ) {
        bound(++count < 128)
        const [name, length] = box(b, view, part, at + n)
        // Some writers repeat the PDF Indexed table in the JP2 header.
        // Keep the raw indices only if both tables give the same RGB triples.
        const start = part + 8
        if (
          name === 'pclr' &&
          !table &&
          palette &&
          length === 14 + palette.length &&
          view.getUint16(start) * 3 === palette.length &&
          view.getUint32(start + 2) === 0x03070707 &&
          palette.every((value, i) => value === b[start + 6 + i])
        )
          table = true
        else if (
          name === 'cmap' &&
          !mapping &&
          length === 20 &&
          // All three columns use component zero in RGB order.
          view.getUint32(start) === 0x100 &&
          view.getUint32(start + 4) === 0x101 &&
          view.getUint32(start + 8) === 0x102
        )
          mapping = true
        else if (name === 'pclr' || name === 'cmap' || name === 'cdef')
          throw unsupportedOperation(
            'Export the JPEG 2000 picture as RGB. Its palette or channel map is unsupported.',
          )
        part += length
      }
      if (table !== mapping) bad()
    }
    at += n
  }
  return result ?? bad()
}
const clamp = (x: number, last: number) => Math.max(0, Math.min(last, x))

export async function componentJpx(
  data: Uint8Array,
  width: number,
  height: number,
  count: number,
  label: string,
  limits: ImageLimits,
  turns: Turns,
  palette?: Uint8Array,
) {
  const { codestreamSteps } = await import('../../codecs/jpeg2000-packets.ts')
  const { tileSteps } = await import('../../codecs/jpeg2000-decode.ts')
  const b = codestream(data, palette)
  const parsed = await inTurns(codestreamSteps(b, limits), turns)
  const { xOrigin, yOrigin, xSize, ySize, components } = parsed.size
  if (xSize - xOrigin !== width || ySize - yOrigin !== height) bad()
  if (components.length !== count)
    throw unsupportedOperation(
      `JPEG 2000 has ${components.length} components for ${label}. Export the picture again.`,
    )
  const bits = components[0]?.precision ?? bad()
  if (![1, 2, 4, 8, 16].includes(bits) || components.some((c) => c.signed || c.precision !== bits))
    throw unsupportedOperation(
      `Use a PDF program for signed, mixed or unusual JPEG 2000 precision in ${label}.`,
    )
  const row = Math.ceil((width * count * bits) / 8)
  // The packed samples and RGB output coexist. Reconstruction keeps
  // floating point component planes and wavelet scratch for one tile.
  const kept = (row + 3 * width) * height
  bound(kept <= limits.maxDecodedBytes)
  for (const tile of parsed.tiles)
    bound(kept + (tile.x1 - tile.x0) * (tile.y1 - tile.y0) * count * 8 <= limits.maxDecodedBytes)
  const result = new Uint8Array(row * height)
  for (const tile of parsed.tiles) {
    const block = await inTurns(tileSteps(b, parsed, tile, 1), turns)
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
      // The transform covers only the first three components.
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
    const half = 2 ** (bits - 1),
      most = 2 * half - 1
    const start = Math.max(xOrigin, tile.x0),
      end = Math.min(xSize, tile.x1)
    const columns = new Uint32Array(Math.max(0, end - start))
    for (const [i, spec] of components.entries()) {
      const plane = block.components[i] ?? bad()
      const { values } = plane
      const last = plane.width - 1
      for (let x = start; x < end; x++)
        columns[x - start] = clamp(Math.floor(x / spec.xSampling) - plane.x0, last)
      for (let y = Math.max(yOrigin, tile.y0); y < Math.min(ySize, tile.y1); y++) {
        const line =
          clamp(Math.floor(y / spec.ySampling) - plane.y0, plane.height - 1) * plane.width
        let bit = (y - yOrigin) * row * 8 + ((start - xOrigin) * count + i) * bits
        for (let x = 0; x < columns.length; x++, bit += bits * count) {
          // Samples are unsigned. Halves round away from zero.
          const value = (values[line + Number(columns[x])] ?? 0) + half
          const n = value > 0 ? Math.min(most, Math.floor(value + 0.5)) : 0
          const at = bit >>> 3
          if (bits === 8) result[at] = n
          else if (bits === 16) {
            result[at] = n >>> 8
            result[at + 1] = n
          } else result[at] = (result[at] ?? 0) | (n << (8 - bits - (bit & 7)))
        }
      }
    }
  }
  return { width, height, result, count, bits }
}
