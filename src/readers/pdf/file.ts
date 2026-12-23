import { ImageError, unsupportedOperation } from '../../errors.ts'
import { pdfStart } from '../../input-format.ts'
import { decodeFilter, filterName } from './filters.ts'
import { type Security, security } from './security.ts'
import {
  ascii,
  Budget,
  bad,
  bound,
  type Dict,
  dict,
  integer,
  Lexer,
  name,
  type Stream,
  stream,
  type Value,
} from './syntax.ts'

type Location = { offset: number; gen: number } | { pack: number; index: number }
const imageFilters = ['DCTDecode', 'JPXDecode', 'CCITTFaxDecode', 'JBIG2Decode']
export class File {
  bytes: Uint8Array
  budget = new Budget()
  trailer: Dict = new Map()
  locations = new Map<number, Location>()
  cache = new Map<number, Value>()
  packed = new Map<number, { data: Uint8Array; offset: number }>()
  rebuilt = false
  /** An object was not at its listed place, or a stream had a wrong length. */
  repaired = false
  private found?: Map<number, { offset: number; gen: number }>
  security?: Security
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }
  async open() {
    const all = this.bytes
    const start = ascii(all, 0, 5) === '%PDF-' ? 0 : pdfStart(all)
    if (start < 0) bad()
    const last = [
      ...ascii(all, Math.max(0, all.length - 4096), all.length).matchAll(/startxref\s+(\d+)/gu),
    ].at(-1)
    // Offsets count from the header. Some programs count bytes before it as well.
    for (const from of start ? [start, 0, -1] : [0, -1]) {
      this.bytes = from > 0 ? all.subarray(from) : all
      if (from < 0) {
        this.rebuild()
        break
      }
      try {
        if (!last) bad()
        await this.xref(integer(Number(last[1])))
        if (!this.trailer.has('Root')) bad()
        break
      } catch (error) {
        if (!(error instanceof ImageError) || error.code !== 'INVALID_INPUT') throw error
        this.locations.clear()
        this.cache.clear()
        this.trailer.clear()
      }
    }
    const encryption = this.get(this.trailer.get('Encrypt'))
    if (this.trailer.has('Encrypt') && !encryption) bad()
    if (encryption) {
      const ids = this.get(this.trailer.get('ID'))
      this.security = await security(dict(encryption), Array.isArray(ids) ? ids[0] : undefined)
    }
    const packs = new Set<number>()
    for (const loc of this.locations.values()) if ('pack' in loc) packs.add(loc.pack)
    if (this.rebuilt)
      for (const [id, loc] of this.locations) {
        if (
          'offset' in loc &&
          name(stream(this.get({ ref: id, gen: loc.gen }))?.dict.get('Type')) === 'ObjStm'
        )
          packs.add(id)
      }
    let size = 0
    for (const id of packs) {
      const s = stream(this.get({ ref: id, gen: 0 })) ?? bad()
      const data = await this.data(s)
      size += data.length
      bound(size <= 16 << 20)
      const l = new Lexer(data, this.budget)
      const first = integer(s.dict.get('First')),
        count = integer(s.dict.get('N'))
      bound(count <= 100000)
      for (let i = 0; i < count; i++) {
        const key = l.uint(),
          offset = first + l.uint()
        if (offset >= data.length || l.p > first) bad()
        if (this.rebuilt && !this.locations.has(key))
          this.locations.set(key, { pack: id, index: i })
        const loc = this.locations.get(key)
        if (loc && 'pack' in loc && loc.pack === id && loc.index === i)
          this.packed.set(key, { data, offset })
      }
    }
    return dict(this.get(this.trailer.get('Root')))
  }
  private async xref(start: number) {
    const seen = new Set<number>()
    const pending = [start]
    while (pending.length) {
      const pos = pending.pop() ?? bad()
      if (seen.has(pos)) continue
      seen.add(pos)
      bound(seen.size <= 256)
      const l = new Lexer(this.bytes, this.budget, pos)
      let d: Dict
      const entries = new Map<number, Location>()
      if (l.word() === 'xref') {
        for (;;) {
          const key = l.word()
          if (key === 'trailer') break
          const first = integer(Number(key)),
            n = l.uint()
          this.budget.objects -= n
          bound(this.budget.objects >= 0)
          for (let i = 0; i < n; i++) {
            const offset = l.uint(),
              gen = l.uint(),
              kind = l.word()
            if (kind !== 'n' && kind !== 'f') bad()
            entries.set(first + i, { offset: kind === 'n' ? offset : -1, gen })
          }
        }
        d = dict(l.value())
        const hybrid = d.get('XRefStm')
        if (hybrid !== undefined) {
          // The table marks objects that only newer readers see as free. Its other entries count.
          const hidden = new Map<number, Location>()
          await this.crossStream(integer(hybrid), hidden)
          for (const [id, loc] of hidden) {
            const listed = entries.get(id)
            if (!listed || ('offset' in listed && listed.offset < 0)) entries.set(id, loc)
          }
        }
      } else d = await this.crossStream(pos, entries)
      for (const [id, loc] of entries) if (!this.locations.has(id)) this.locations.set(id, loc)
      for (const [key, v] of d) if (!this.trailer.has(key)) this.trailer.set(key, v)
      if (d.has('Prev')) pending.push(integer(d.get('Prev')))
    }
  }
  private async crossStream(pos: number, entries: Map<number, Location>) {
    const s = stream(this.object(pos)) ?? bad(),
      d = s.dict
    if (name(d.get('Type')) !== 'XRef') bad()
    const b = await this.data(s)
    const widths = d.get('W'),
      index = d.get('Index') ?? [0, d.get('Size') ?? null]
    if (!Array.isArray(widths) || widths.length !== 3 || !Array.isArray(index) || index.length % 2)
      bad()
    let p = 0
    const read = (v?: Value) => {
      const n = integer(v)
      if (n > 8 || p + n > b.length) bad()
      let x = 0
      for (let i = 0; i < n; i++) x = x * 256 + (b[p++] ?? 0)
      return integer(x)
    }
    for (let i = 0; i < index.length; i += 2) {
      const first = integer(index[i]),
        count = integer(index[i + 1])
      this.budget.objects -= count
      bound(this.budget.objects >= 0)
      for (let j = 0; j < count; j++) {
        const kind = widths[0] ? read(widths[0]) : 1,
          x = read(widths[1]),
          y = read(widths[2])
        entries.set(
          first + j,
          kind === 2 ? { pack: x, index: y } : { offset: kind === 1 ? x : -1, gen: y },
        )
      }
    }
    return d
  }
  private rebuild() {
    this.rebuilt = true
    const b = this.bytes
    for (let i = 0; i < b.length; i++) {
      if (i && b[i - 1] !== 10 && b[i - 1] !== 13) continue
      const line = ascii(b, i, i + 60)
      const m = /^[ \t]*(?:(\d+)\s+(\d+)\s+obj\b|trailer\b)/u.exec(line)
      if (!m) continue
      bound(--this.budget.objects >= 0)
      if (!m[1]) {
        const d = dict(new Lexer(b, this.budget, i + m[0].length).value())
        for (const [k, v] of d) this.trailer.set(k, v)
        continue
      }
      const ref = integer(Number(m[1])),
        gen = integer(Number(m[2]))
      this.locations.set(ref, { offset: i, gen })
      const v = this.object(i)
      if (v instanceof Map && name(v.get('Type')) === 'Catalog')
        this.trailer.set('Root', { ref, gen })
      const s = stream(v)
      if (s) {
        if (name(s.dict.get('Type')) === 'XRef') for (const [k, x] of s.dict) this.trailer.set(k, x)
        const length = s.dict.get('Length')
        if (typeof length === 'number') i = s.start + integer(length) - 1
      }
    }
  }
  private object(offset: number, expected?: number, generation?: number): Value {
    const l = new Lexer(this.bytes, this.budget, offset)
    const id = l.uint(),
      gen = l.uint()
    if (l.word() !== 'obj' || (expected !== undefined && (expected !== id || generation !== gen)))
      bad()
    const v = l.value()
    if (!(v instanceof Map)) return v
    l.skip()
    if (ascii(this.bytes, l.p, l.p + 6) !== 'stream') return v
    l.p += 6
    while (this.bytes[l.p] === 32) l.p++
    if (this.bytes[l.p] === 13) l.p++
    if (this.bytes[l.p] === 10) l.p++
    return { dict: v, id, gen, start: l.p }
  }
  // One wrong place in the table must not hide the object. Look for it in the file.
  private listed(offset: number, ref: number, gen: number): Value {
    try {
      return this.object(offset, ref, gen)
    } catch (error) {
      if (!(error instanceof ImageError) || error.code !== 'INVALID_INPUT' || this.rebuilt)
        throw error
      const place = this.search().get(ref)
      if (!place || place.gen !== gen || place.offset === offset) throw error
      this.repaired = true
      return this.object(place.offset, ref, gen)
    }
  }
  private search() {
    if (this.found) return this.found
    this.found = new Map()
    const b = this.bytes
    for (let i = 0; i < b.length; i++) {
      const digit = b[i] ?? 0
      if (digit < 48 || digit > 57 || (i && b[i - 1] !== 10 && b[i - 1] !== 13)) continue
      const m = /^(\d+)\s+(\d+)\s+obj\b/u.exec(ascii(b, i, i + 40))
      if (!m) continue
      bound(--this.budget.objects >= 0)
      this.found.set(integer(Number(m[1])), { offset: i, gen: integer(Number(m[2])) })
    }
    return this.found
  }
  // The data of a stream with a wrong length ends at the next end marker.
  private streamEnd(start: number, max: number) {
    const b = this.bytes,
      limit = Math.min(b.length - 9, start + max + 2)
    let p = start
    while (p <= limit && !(b[p] === 101 && ascii(b, p, p + 9) === 'endstream')) p++
    this.budget.charge(p - start)
    if (p > limit) bad()
    this.repaired = true
    if (p > start && b[p - 1] === 10) p--
    if (p > start && b[p - 1] === 13) p--
    return p
  }
  get(v?: Value): Value {
    let depth = 0
    while (v && typeof v === 'object' && 'ref' in v) {
      bound(++depth < 32)
      const { ref, gen } = v
      const loc = this.locations.get(ref)
      if (!loc || ('offset' in loc ? loc.offset < 0 || loc.gen !== gen : gen !== 0)) return null
      if (!this.cache.has(ref)) {
        const pack = this.packed.get(ref)
        const value =
          'offset' in loc
            ? this.listed(loc.offset, ref, gen)
            : pack
              ? new Lexer(pack.data, this.budget, pack.offset).value()
              : bad()
        this.cache.set(ref, value)
      }
      v = this.cache.get(ref)
    }
    return v ?? null
  }
  nums(v: Value | undefined, count?: number) {
    const a = this.get(v)
    if (!Array.isArray(a) || (count !== undefined && a.length !== count) || a.length > 64) bad()
    return a.map((x) => {
      const n = this.get(x)
      return typeof n === 'number' ? n : bad()
    })
  }
  filters(d: Dict) {
    const v = this.get(d.get('Filter'))
    const a = Array.isArray(v) ? v : v ? [v] : []
    bound(a.length <= 8)
    return a.map((x) => filterName(name(this.get(x)) ?? bad()))
  }
  params(d: Dict, index: number) {
    const p = this.get(d.get('DecodeParms'))
    const raw = Array.isArray(p) ? this.get(p[index]) : p
    const out: Dict = new Map()
    if (raw)
      for (const [key, v] of dict(raw)) {
        bound(out.size < 64)
        out.set(key, this.get(v))
      }
    return out
  }
  async data(
    s: Stream,
    image: boolean | 'rows' = false,
    expected?: number,
    max = image ? 48 << 20 : 8 << 20,
  ) {
    const { dict: d, start } = s
    if (d.has('F')) throw unsupportedOperation('Export the external PDF stream into the file.')
    let b: Uint8Array
    if (s.inline) b = s.inline
    else {
      const length = this.get(d.get('Length'))
      let end = typeof length === 'number' && length >= 0 ? start + integer(length) : -1
      if (
        end < 0 ||
        end > this.bytes.length ||
        !/^\s*endstream/u.test(ascii(this.bytes, end, end + 20))
      )
        end = this.streamEnd(start, max)
      b = this.bytes.subarray(start, end)
    }
    bound(b.length <= max)
    this.budget.charge(b.length)
    const filters = this.filters(d)
    if (this.security && !s.inline) b = await this.security.decrypt(s, b)
    for (const [i, filter] of filters.entries()) {
      if (
        image &&
        i === filters.length - 1 &&
        (imageFilters.includes(filter) || (image === 'rows' && filter === 'FlateDecode'))
      )
        break
      b = await decodeFilter(b, filter, this.params(d, i), max, expected)
      this.budget.charge(b.length)
    }
    bound(b.length <= max)
    return b
  }
}
