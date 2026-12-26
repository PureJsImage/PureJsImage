import { ImageError, unsupportedOperation } from '../../errors.ts'
import { pdfStart } from '../../input-format.ts'
import { defaultImageLimits } from '../../limits.ts'
import type { Profile, Space } from './colors.ts'
import { damagedData, damageNote, decodeFilter, filterName } from './filters.ts'
import type { Kept } from './kept.ts'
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
/** Estimated memory of all objects that stay in the cache. */
const mostKept = 128 << 20
/** Tokens for one object. Larger ones are lists that figures and pages do not need. */
const mostTokens = 2_000_000
/** Drawing commands of one page. Plots and maps can have tens of megabytes. */
export const mostCommands = 64 << 20
const smallStream = 65536
const mostSmall = 4 << 20
/** Data of all color profiles and tint functions that stay ready for their next use. */
const mostProfiles = 16 << 20

export class File {
  maxPixels = defaultImageLimits.maxPixels
  workingBytes = 110 << 20
  bytes: Uint8Array
  budget: Budget
  trailer: Dict = new Map()
  locations = new Map<number, Location>()
  cache = new Map<number, Value>()
  packed = new Map<number, { data: Uint8Array; offset: number }>()
  rebuilt = false
  /** An object was not at its listed place, or a stream had a wrong length. */
  repaired = false
  /** A page uses what is left of damaged data and colors, and calls this. Others stop there. */
  damage?: (why: string) => void
  /** Color spaces of one read, and the room for their tables. */
  spaces = new WeakMap<Value[], Space>()
  spaceRoom = mostProfiles
  /** Large decoded streams for several drawings of one page. */
  kept?: { readonly pictures: Kept; readonly commands: Kept }
  /** One read uses its own limits, and the same objects. */
  private shared = {
    found: undefined as Map<number, { offset: number; gen: number }> | undefined,
    room: mostKept,
    failed: new Map<number, ImageError>(),
    strings: new WeakMap<Uint8Array, { id: number; gen: number }>(),
    programs: new Map<Stream, Uint8Array | undefined>(),
    programBytes: 0,
    profiles: new Map<Stream, Profile>(),
    profileBytes: 0,
  }
  security?: Security
  constructor(bytes: Uint8Array, signal?: AbortSignal) {
    this.bytes = bytes
    this.budget = new Budget(signal)
  }
  /** The same file for one read, which has its own signal and limits. */
  forRead(signal: AbortSignal | undefined) {
    const file = new File(this.bytes, signal)
    const { budget, spaces, spaceRoom } = file
    return Object.assign(file, this, { budget, spaces, spaceRoom })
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
        this.shared.failed.clear()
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
      if (this.budget.turns.due) await this.budget.turns.next()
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
          let first = integer(Number(key))
          const n = l.uint()
          this.budget.objects -= n
          bound(this.budget.objects >= 0)
          for (let i = 0; i < n; i++) {
            const offset = l.uint(),
              gen = l.uint(),
              kind = l.word()
            if (kind !== 'n' && kind !== 'f') bad()
            // Some programs start at 1, but list the entry of object 0 first.
            if (first === 1 && !i && kind === 'f' && offset === 0 && gen === 65535) first = 0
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
      // A digit, a space, a tab or the t of trailer.
      const first = b[i] ?? 0
      if ((first < 48 || first > 57) && first !== 32 && first !== 9 && first !== 116) continue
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
  private object(
    offset: number,
    expected?: number,
    generation?: number,
    l = new Lexer(this.bytes, this.budget, offset),
  ): Value {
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
  private listed(l: Lexer, offset: number, ref: number, gen: number): Value {
    try {
      return this.object(offset, ref, gen, l)
    } catch (error) {
      if (!(error instanceof ImageError) || error.code !== 'INVALID_INPUT' || this.rebuilt)
        throw error
      const place = this.search().get(ref)
      // Some programs list deleted objects at the start of the file. ISO 32000-1, 7.3.10: a reference
      // to an object that does not exist is null.
      if (!place && offset === 0) return null
      if (!place || place.gen !== gen || place.offset === offset) throw error
      this.repaired = true
      l.p = place.offset
      return this.object(place.offset, ref, gen, l)
    }
  }
  private search() {
    if (this.shared.found) return this.shared.found
    const found = new Map<number, { offset: number; gen: number }>()
    this.shared.found = found
    const b = this.bytes
    for (let i = 0; i < b.length; i++) {
      const digit = b[i] ?? 0
      if (digit < 48 || digit > 57 || (i && b[i - 1] !== 10 && b[i - 1] !== 13)) continue
      const m = /^(\d+)\s+(\d+)\s+obj\b/u.exec(ascii(b, i, i + 40))
      if (!m) continue
      bound(--this.budget.objects >= 0)
      found.set(integer(Number(m[1])), { offset: i, gen: integer(Number(m[2])) })
    }
    return found
  }
  // The data of a stream with a wrong length ends at the next end marker.
  private streamEnd(start: number, max: number) {
    const b = this.bytes,
      limit = Math.min(b.length - 9, start + max + 2)
    let p = start
    while (
      p <= limit &&
      !(b[p] === 101 && b[p + 1] === 110 && b[p + 2] === 100 && ascii(b, p, p + 9) === 'endstream')
    )
      p++
    this.budget.charge(p - start)
    if (p > limit) bad()
    this.repaired = true
    if (p > start && b[p - 1] === 10) p--
    if (p > start && b[p - 1] === 13) p--
    return p
  }
  private parse(loc: Location, ref: number, gen: number): Value {
    const { budget, shared } = this
    // Many pages can use the same damaged object. Read it once.
    const failure = shared.failed.get(ref)
    if (failure) throw failure
    const { tokens } = budget
    budget.tokens = Math.min(tokens, mostTokens)
    const allowed = budget.tokens
    try {
      const pack = this.packed.get(ref)
      const l =
        'offset' in loc
          ? new Lexer(this.bytes, budget, loc.offset)
          : pack
            ? new Lexer(pack.data, budget, pack.offset)
            : bad()
      // Object streams and inline images have already been decrypted as a whole.
      if (this.security && 'offset' in loc) {
        const owner = { id: ref, gen }
        l.onString = (value) => {
          shared.strings.set(value, owner)
        }
      }
      l.room = shared.room
      const value = 'offset' in loc ? this.listed(l, loc.offset, ref, gen) : l.value()
      shared.room = l.room
      return value
    } catch (error) {
      if (error instanceof ImageError && error.code === 'INVALID_INPUT')
        shared.failed.set(ref, error)
      throw error
    } finally {
      budget.tokens += tokens - allowed
    }
  }
  get(v?: Value): Value {
    let depth = 0
    while (v && typeof v === 'object' && 'ref' in v) {
      bound(++depth < 32)
      const { ref, gen } = v
      const loc = this.locations.get(ref)
      if (!loc || ('offset' in loc ? loc.offset < 0 || loc.gen !== gen : gen !== 0)) return null
      if (!this.cache.has(ref)) this.cache.set(ref, this.parse(loc, ref, gen))
      v = this.cache.get(ref)
    }
    return v ?? null
  }
  async string(value: Uint8Array) {
    const owner = this.shared.strings.get(value)
    if (!this.security || !owner) return value
    this.budget.charge(value.length)
    return this.security.decrypt(owner, value, true)
  }
  nums(v: Value | undefined, count?: number) {
    const a = this.get(v)
    if (!Array.isArray(a) || (count === undefined ? a.length > 64 : a.length !== count)) bad()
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
  /** The instructions of a page or a form. Many pages can share a small one. */
  async program(s: Stream, max = mostCommands) {
    const { budget, shared } = this
    const long = this.kept?.commands.find(s)
    const known = shared.programs.get(s) ?? (long && long.length <= max ? long : undefined)
    if (known) {
      budget.charge(known.length)
      return known
    }
    const read = () => this.data(s, false, undefined, max, {})
    const [b, damage] = this.damage ? await this.damages(read) : [await read(), []]
    for (const why of damage) this.damage?.(why)
    // The next page that uses damaged instructions needs its own note.
    if (damage.length) return b
    if (b.buffer !== this.bytes.buffer && this.kept?.commands.claim(s, b.length)) {
      const own = b.length < b.buffer.byteLength ? b.slice() : b
      this.kept.commands.add(s, own)
      return own
    }
    // Most streams are used once. Keep only those that come back.
    const again = shared.programs.has(s)
    if (!again) shared.programs.set(s, undefined)
    else if (b.length <= smallStream && shared.programBytes + b.length <= mostSmall) {
      shared.programBytes += b.length + 1024
      shared.programs.set(s, b.slice())
    }
    return b
  }
  /** Do something, and also return what was damaged. Each reason comes once. */
  async damages<T>(action: () => Promise<T>): Promise<[T, string[]]> {
    const outer = this.damage
    const found = new Set<string>()
    this.damage = (why) => found.add(why)
    try {
      return [await action(), [...found]]
    } finally {
      if (outer) this.damage = outer
      else delete this.damage
    }
  }
  /** A color profile, ready to use. Many colors and pictures share a few of them. */
  async profile(s: Stream, parse: (data: Uint8Array) => Profile) {
    const { shared } = this
    const known = shared.profiles.get(s)
    if (known) return known
    const data = await this.data(s)
    const profile = parse(data)
    const size = data.length + 16384
    if (shared.profileBytes + size <= mostProfiles) {
      shared.profileBytes += size
      shared.profiles.set(s, profile)
    }
    return profile
  }
  async data(
    s: Stream,
    image: boolean | 'rows' = false,
    expected?: number,
    max = image ? 48 << 20 : 8 << 20,
    /** Take the part before the damage when the page can say so in a note. It gets the length. */
    part?: { known?: number },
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
    let whole = true
    const damaged =
      part && this.damage
        ? () => {
            whole = false
          }
        : undefined
    if (this.security && !s.inline) b = await this.security.decrypt(s, b)
    for (const [i, filter] of filters.entries()) {
      if (
        image &&
        i === filters.length - 1 &&
        (imageFilters.includes(filter) || (image === 'rows' && filter === 'FlateDecode'))
      )
        break
      bound(--this.budget.streams >= 0)
      b = await decodeFilter(b, filter, this.params(d, i), max, expected, damaged)
      this.budget.charge(b.length)
    }
    bound(b.length <= max)
    const packed = imageFilters.includes(filters.at(-1) ?? '')
    if (whole && !(image && part && this.damage && !packed && b.length < (expected ?? 0))) return b
    if (image && !b.length) throw damagedData()
    this.damage?.(damageNote)
    if (!expected || b.length >= expected) return b
    if (part) part.known = b.length
    const full = new Uint8Array(expected).fill(255)
    full.set(b)
    return full
  }
}
