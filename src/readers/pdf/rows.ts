import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { paint, rowColors, spaceOf, whiten } from './colors.ts'
import type { File } from './file.ts'
import { damagedData, damageNote, inflate, isDamage, predictor } from './filters.ts'
import { type Figure, info } from './pages.ts'
import { bad, bound, stream } from './syntax.ts'

const byRow = (encoding: string) => encoding === 'raw' || encoding === 'FlateDecode'

export function canReadRows(file: File, fig: Figure) {
  if (!byRow(fig.encoding)) return false
  return canReadMask(file, fig)
}

export function canReadMask(file: File, fig: Figure) {
  if (!fig.mask) return true
  if (!byRow(fig.mask) && !(fig.encoding === 'DCTDecode' && fig.mask === 'DCTDecode')) return false
  const d = fig.source.dict
  const mask = stream(file.get(d.get('SMask'))) ?? stream(file.get(d.get('Mask'))) ?? bad()
  return (
    file.get(mask.dict.get('Width')) === fig.width &&
    file.get(mask.dict.get('Height')) === fig.height
  )
}

const short = () => invalidInput('The PDF picture ends early. Save a new copy with a PDF program.')

export async function samples(
  file: File,
  fig: Figure,
  plainMask: boolean,
  key?: number[],
  borrow = false,
) {
  const { width, height, bits, source, resources } = fig
  const d = source.dict
  const space = plainMask ? { kind: 'gray', channels: 1 } : await spaceOf(file, d, resources)
  const decode = d.has('Decode') ? file.nums(d.get('Decode'), space.channels * 2) : undefined
  if (key && key.length !== space.channels * 2) bad()
  // A JPEG consumes each mask band before asking for another. Let it
  // borrow the original bytes instead of making three copies of each gray.
  const colors = borrow ? (data: Uint8Array) => data : rowColors(width, bits, space, decode, key)
  const row = Math.ceil((width * bits * space.channels) / 8)
  const flate = fig.encoding === 'FlateDecode'
  const filter = flate ? predictor(file.params(d, file.filters(d).length - 1)) : undefined
  // Predictor rows are independent of the image width. A row may end
  // between image rows, but must fit the largest supported scanline.
  const unit = filter?.row ?? row
  bound(unit <= 100000 * 8)
  const stride = filter?.stride ?? row
  const expected = Math.ceil((row * height) / unit) * stride
  // A row of PNG filters can end with the picture. It has one byte more than the picture gets.
  const needs = stride > unit ? row * height + expected / stride : expected
  // Allow zlib overhead on large incompressible images. Keep the old
  // limit for buffers created by filters that precede Flate.
  const max = file.filters(d).length > 1 ? 48 << 20 : Math.max(48 << 20, expected + (1 << 20))
  let data = await file.data(source, 'rows', undefined, max)
  /** The bytes of the picture before the damage. */
  let known = Infinity
  if (!flate && data.length < expected) {
    if (!file.damage || !data.length) throw short()
    bound(expected <= file.workingBytes)
    known = data.length
    file.damage(damageNote)
    const full = new Uint8Array(expected).fill(255)
    full.set(data)
    data = full
  }
  if (flate) file.budget.charge(expected)
  // Some writers pad an 8-bit soft mask to twice its declared size.
  // Keep ignoring extra samples within a bounded allowance.
  const extra = filter ? 0 : Math.min(Math.max(65536, expected), Math.max(0, (48 << 20) - expected))
  const chunks = flate ? inflate(data, expected + extra) : undefined
  // The inflater gives us ownership of its output. Release complete buffers
  // promptly, even when a long skipped prefix creates little JS garbage.
  const release = typeof ArrayBuffer.prototype.transfer === 'function'
  let chunk: Uint8Array = new Uint8Array()
  let scratch = new Uint8Array()
  let at = 0
  let position = 0
  let tail: Uint8Array = new Uint8Array()

  let broken = false
  function damaged(error: unknown) {
    if (!file.damage || !isDamage(error)) throw error
    broken = true
    file.damage(damageNote)
    return undefined
  }

  async function take(rows: number, skip: boolean, signal?: AbortSignal) {
    if (!chunks) bad()
    const size = rows * stride
    const keep = !skip || (filter && filter.row !== filter.stride)
    if (keep && scratch.length < size) scratch = new Uint8Array(size)
    const band = scratch.subarray(0, keep ? size : 0)
    /** Bytes that the picture still needs. Its last row can end early. */
    const needed = Math.min(size, needs - (position / unit) * stride)
    let p = 0
    while (p < size && !broken) {
      if (at === chunk.length) {
        throwIfAborted(signal)
        if (release && at && chunk.buffer instanceof ArrayBuffer && at === chunk.buffer.byteLength)
          chunk.buffer.transfer(0)
        const part = await chunks.next().catch(damaged)
        if (!part) break
        if (part.done) {
          chunk = new Uint8Array()
          at = 0
          if (p < needed) damaged(short())
          break
        }
        chunk = part.value
        at = 0
      }
      const n = Math.min(chunk.length - at, size - p)
      if (band.length) band.set(chunk.subarray(at, at + n), p)
      at += n
      p += n
    }
    const from = position,
      whole = p < needed ? p - (p % stride) : p
    if (p < needed) known = Math.min(known, from + (filter ? (whole / stride) * unit : p))
    position += rows * unit
    // Finish the checksum check before the last pixels leave the reader.
    if (position >= row * height && !broken) {
      file.budget.charge(chunk.length - at)
      for (;;) {
        const part = await chunks.next().catch(damaged)
        if (!part || part.done) break
        throwIfAborted(signal)
        file.budget.charge(part.value.length)
      }
    }
    if (!keep) return band
    // The color of these samples changes later. For plain gray, 255 is white already.
    if (!filter) return p < size ? band.fill(255, p) : band
    const good = filter.undo(band.subarray(0, whole), !!file.damage)
    if (good.length === rows * unit) return good
    if (from + good.length < row * height) {
      if (!broken) damaged(damagedData())
      known = Math.min(known, from + good.length)
    }
    const full = new Uint8Array(rows * unit).fill(255)
    full.set(good)
    return full
  }
  const limit = Math.max(1, Math.floor((512 << 10) / stride))
  /** The bytes of the picture from one place to another. */
  async function bytesOf(start: number, end: number, signal?: AbortSignal) {
    if (!flate) return data.subarray(start, end)
    const skipTo = start - (start % unit)
    while (position < skipTo) await take(Math.min((skipTo - position) / unit, limit), true, signal)
    // A predictor row that straddles a band leaves a small suffix.
    if (end <= position)
      return tail.subarray(tail.length + start - position, tail.length + end - position)
    const prefix = position - start
    const bytes = await take(Math.ceil((end - position) / unit), false, signal)
    const saved = tail
    if (position > end) tail = bytes.slice(bytes.length - (position - end))
    if (prefix <= 0) return bytes.subarray(-prefix)
    const joined = new Uint8Array(end - start)
    joined.set(saved.subarray(saved.length - prefix))
    joined.set(bytes.subarray(0, joined.length - prefix), prefix)
    return joined
  }
  return {
    close: () => chunks?.return(),
    async read(
      x: number,
      y: number,
      w: number,
      h: number,
      alpha?: Uint8Array,
      signal?: AbortSignal,
    ) {
      const start = y * row,
        end = start + h * row
      const pixels = colors(await bytesOf(start, end, signal), h, x, w, alpha)
      if (known < end && !borrow)
        whiten(pixels, known - start, row, bits * space.channels, x, w, alpha)
      return pixels
    },
  }
}

export async function openRows(file: File, fig: Figure, page: boolean) {
  const { dict: d } = fig.source
  const soft = stream(file.get(d.get('SMask')))
  const value = soft ?? file.get(d.get('Mask'))
  const mask = stream(value)
  const key = Array.isArray(value) && !fig.stencil ? file.nums(value) : undefined
  const main = await samples(file, fig, false, key)
  const spec = mask && info(file, mask)
  const opacity =
    mask && spec
      ? await samples(
          file,
          { ...fig, ...spec, source: mask },
          !page && spec.bits === 8 && !mask.dict.has('Decode'),
        )
      : undefined
  const matte = mask && file.get(mask.dict.get('Matte'))
  const mixed = Array.isArray(matte) ? file.nums(matte, matte.length).map((v) => v * 255) : []
  const color = page && fig.stencil ? paint(fig.color) : 0
  const rgba = !page && !fig.stencil && (d.has('SMask') || d.has('Mask'))
  return {
    async close() {
      await main.close()
      await opacity?.close()
    },
    async read(x: number, y: number, w: number, h: number, signal?: AbortSignal) {
      const alpha = key ? new Uint8Array(w * h).fill(255) : undefined
      const pixels = await main.read(x, y, w, h, alpha, signal)
      if (!page && fig.stencil) {
        for (let i = 0; i < pixels.length; i++) pixels[i] = 255 - (pixels[i] ?? 0)
        return pixels
      }
      if (!rgba && !opacity && !key && !fig.stencil) return pixels
      const maskPixels = await opacity?.read(x, y, w, h, undefined, signal)
      const out = rgba ? new Uint8Array(w * h * 4) : pixels
      for (let i = 0, p = 0, q = 0; i < w * h; i++, p += 3) {
        const m = maskPixels?.[p] ?? 0
        const seen = fig.stencil
          ? 255 - (pixels[p] ?? 0)
          : maskPixels
            ? soft
              ? m
              : 255 - m
            : (alpha?.[i] ?? 255)
        for (let k = 0; k < 3; k++) {
          const v = fig.stencil ? (color >>> (16 - 8 * k)) & 255 : (pixels[p + k] ?? 0)
          if (page) out[q++] = Math.round((seen * v + (255 - seen) * 255) / 255)
          else {
            const behind = mixed[mixed.length === 3 ? k : 0]
            out[q++] = !seen
              ? 255
              : seen === 255 || behind === undefined
                ? v
                : Math.max(0, Math.min(255, Math.round(behind + ((v - behind) * 255) / seen)))
          }
        }
        if (rgba) out[q++] = seen
      }
      return out
    },
  }
}
