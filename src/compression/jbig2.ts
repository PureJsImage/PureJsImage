import { atOnce } from '../turns.ts'
import {
  arithmetic,
  Bitmap,
  Budget,
  bad,
  bound,
  Input,
  maxPixels,
  unsupported,
} from './jbig2/core.ts'
import { halftone, type Patterns, patterns } from './jbig2/halftone.ts'
import { customTable, type Table } from './jbig2/huffman.ts'
import { genericSteps, mmr, offsets, refineSteps } from './jbig2/regions.ts'
import { segments } from './jbig2/segments.ts'
import { type Dictionary, dictionary, textRegion } from './jbig2/symbols.ts'

interface Options {
  globals?: Uint8Array
  page?: number
  width?: number
  height?: number
}

type Resource = Dictionary | Bitmap | Table | Patterns

interface Page {
  width: number
  height: number
  data: Uint8Array
  /** Pixels that were decoded and drawn. A small page can take much more than its size. */
  work: number
}

/** Decode one page. Each row starts on a byte boundary, most significant bit first. One means black. */
export const decodeJbig2 = (bytes: Uint8Array, options?: Options): Page =>
  atOnce(jbig2Steps(bytes, options))

/** The same in short steps, for `inTurns`. */
export function* jbig2Steps(bytes: Uint8Array, options: Options = {}): Generator<undefined, Page> {
  const b = new Budget(),
    number = options.page ?? 1
  if (!Number.isSafeInteger(number) || number < 1) bad('an invalid page number')
  bound(bytes.length + (options.globals?.length ?? 0) <= 64 << 20)
  const all = options.globals ? segments(b, options.globals, true) : []
  for (const s of segments(b, bytes)) if (!s.page || s.page === number) all.push(s)
  const resources = new Map<number, Resource>(),
    seen = new Set<number>()
  let page: Bitmap | undefined,
    flags = 0,
    striped = false,
    line = 0,
    closed = false
  let direct: Bitmap | undefined
  for (const s of all) {
    yield
    const { type, id } = s,
      r = new Input(s.data)
    if (seen.has(id) || (s.page && closed)) bad('an invalid segment order')
    seen.add(id)
    const dicts: Dictionary[] = [],
      tables: Table[] = [],
      refs: Bitmap[] = [],
      patternRefs: Patterns[] = []
    // A comment can point at any segment, also at one that holds no picture.
    for (const key of type === 62 ? [] : s.refs) {
      const item = resources.get(key) ?? bad('a missing segment reference')
      if (item instanceof Bitmap) refs.push(item)
      else if ('symbols' in item) dicts.push(item)
      else if ('tiles' in item) patternRefs.push(item)
      else tables.push(item)
    }
    if (type === 0 || type === 4 || type === 6 || type === 7) {
      if (dicts.length + tables.length !== s.refs.length) bad('a wrong dictionary reference')
    } else if (![20, 22, 23, 40, 42, 43, 62].includes(type) && s.refs.length) {
      bad('unexpected segment references')
    }
    if (type === 48) {
      if (page || !s.page) bad('invalid page information')
      const w = r.u32()
      let h = r.u32()
      r.take(8)
      flags = r.byte()
      if (flags & 128) unsupported('color pages')
      striped = !!(r.u16() & 32768)
      if (h === 0xffffffff) {
        if (!striped) bad('an unknown page height without stripes')
        h = 0
        for (const stripe of all) if (stripe.type === 50) h = new Input(stripe.data).u32() + 1
      }
      if (
        (options.width !== undefined && w !== options.width) ||
        (options.height !== undefined && h !== options.height)
      )
        bad('dimensions that disagree with the PDF')
      // A 600 dpi scan can be one region on empty paper. Write its packed rows
      // straight to the page. It needs one decision per pixel and no second bitmap.
      if (w * h > maxPixels) {
        const next = all[1]
        bound(
          all.length === 2 &&
            s === all[0] &&
            (next?.type === 38 || next?.type === 39) &&
            next.page === number &&
            next.data.length <= 1 << 20 &&
            !(flags & 4),
        )
        page = new Bitmap(b, w, h, 0, undefined, 36_000_000)
        direct = page
        b.work += w * h
      } else {
        page = new Bitmap(b, w, h, (flags >> 2) & 1)
        b.work += 6 * w * h
      }
    } else if (type === 49) {
      if (!page || !s.page) bad()
      closed = true
    } else if (type === 50) {
      const next = r.u32() + 1
      if (!striped || !page || !s.page || next <= line || next > page.h)
        bad('an invalid stripe boundary')
      line = next
    } else if (type === 51 || type === 52) continue
    else if (type === 62) {
      if (r.u32() >= 0x80000000) unsupported('a required extension')
    } else if (type === 0) resources.set(id, dictionary(b, r, dicts, tables))
    else if (type === 16) resources.set(id, patterns(b, r))
    else if (type === 53) resources.set(id, customTable(b, r))
    else {
      const w = r.u32(),
        h = r.u32(),
        x = r.u32(),
        y = r.u32(),
        op = r.byte()
      if (op > 4) unsupported('a color or reserved region operator')
      const combine = flags & 64 ? op : (flags >> 3) & 3
      let image: Bitmap
      if (type === 4 || type === 6 || type === 7) image = textRegion(b, r, w, h, dicts, tables)
      else if (type === 20 || type === 22 || type === 23) {
        if (s.refs.length !== 1) bad()
        image = halftone(b, r, w, h, patternRefs[0] ?? bad())
      } else if (type === 36 || type === 38 || type === 39) {
        const f = r.byte(),
          t = (f >> 1) & 3
        if (f & 240) unsupported('extended generic templates')
        const a = offsets(r, f & 1 ? 0 : t ? 1 : 4)
        const data = r.take(s.data.length - r.pos - (s.length === 0xffffffff ? 4 : 0))
        const rows = s.length === 0xffffffff ? r.u32() : h
        if (rows > h) bad('a wrong generic row count')
        if (direct)
          bound(
            !f &&
              !x &&
              !y &&
              w === direct.w &&
              rows === direct.h &&
              (combine === 0 || combine === 2 || combine === 4),
          )
        if (f & 1) image = mmr(b, w, rows, data)
        else {
          b.reserve(65536)
          const contexts = new Uint8Array(65536)
          image = yield* genericSteps(
            b,
            arithmetic(data),
            contexts,
            w,
            rows,
            t,
            a,
            !!(f & 8),
            undefined,
            direct,
          )
        }
      } else if (type === 40 || type === 42 || type === 43) {
        const f = r.byte(),
          a = offsets(r, f & 1 ? 0 : 2)
        if (f & 252) bad('invalid refinement flags')
        if (s.refs.length !== refs.length || refs.length > 1) bad('invalid refinement references')
        const ref = refs[0] ?? page ?? bad()
        b.reserve(8192)
        image = yield* refineSteps(
          b,
          arithmetic(r.rest()),
          new Uint8Array(8192),
          w,
          h,
          f & 1,
          a,
          ref,
          refs.length ? 0 : -x,
          refs.length ? 0 : -y,
          !!(f & 2),
        )
      } else unsupported(`segment type ${type}`)
      if (type & 2) {
        if (!page || !s.page) bad('a region without a page')
        if (image !== page) page.draw(b, image, x, y, combine)
      } else resources.set(id, image)
    }
  }
  if (!page) bad('no page information')
  const { w: width, h: height, data, stride } = page
  if (width & 7)
    for (let i = stride - 1; i < data.length; i += stride)
      data[i] = (data[i] ?? 0) & (255 << (-width & 7))
  return { width, height, data, work: b.spent }
}
