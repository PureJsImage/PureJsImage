import type { File } from '../../readers/pdf/file.ts'
import { bad, bound, integer, Lexer, name, stream, type Value } from '../../readers/pdf/syntax.ts'
import { lowerBound } from '../../text/tables.ts'

type Range = { first: number; last: number; value: number | string }
function string(v: Value) {
  if (!(v instanceof Uint8Array) || v.length > 128 || v.length % 2) bad()
  let s = ''
  for (let i = 0; i < v.length; i += 2)
    s += String.fromCharCode((v[i] ?? 0) * 256 + (v[i + 1] ?? 0))
  return s
}
function code(v: Value) {
  if (!(v instanceof Uint8Array) || !v.length || v.length > 4) bad()
  let n = 0
  for (const b of v) n = n * 256 + b
  return n + v.length * 2 ** 32
}
function increment(s: string, n: number) {
  if (!n) return s
  let result = ''
  for (let i = s.length - 1; i >= 0; i--) {
    const next = s.charCodeAt(i) + n
    result = String.fromCharCode(next & 65535) + result
    n = Math.floor(next / 65536)
  }
  return result
}

export interface CodeMap {
  collection?: string
  decode?(code: number, size: number): string | undefined
  vertical: boolean
  missing: boolean
  accepts(code: number, size: number): boolean
  get(code: number, size: number): number | string | undefined
}

// Store ranges, even when one range covers the whole four-byte code space.
export async function readMap(
  file: File,
  v: Value,
  depth = 0,
  room = { entries: 24576, bytes: 1 << 20 },
): Promise<CodeMap> {
  bound(depth < 4)
  const s = stream(v)
  if (!s) {
    const n = name(v) ?? ''
    if (n && !/^Identity-[HV]$/u.test(n)) {
      const known = (await import('./cjk.ts')).predefined(n)
      if (known) return known
    }
    return {
      vertical: n.endsWith('-V'),
      missing: !/^Identity-[HV]$/u.test(n),
      accepts: (_, size) => size === 2,
      get: (c) => c,
    }
  }
  const lexer = new Lexer(await file.data(s, false, undefined, 1 << 20), file.budget)
  room.bytes -= lexer.b.length
  bound(room.bytes >= 0)
  lexer.room = 12 << 20
  let base = file.get(s.dict.get('UseCMap')),
    mode = file.get(s.dict.get('WMode'))
  const spaces: Range[] = [],
    entries: Range[] = []
  let prev: Value = null
  const add = (first: number, last: number, value: number | string) => {
    bound(--room.entries >= 0)
    entries.push({ first, last, value })
  }
  for (;;) {
    lexer.skip()
    if (lexer.p >= lexer.b.length) break
    const token = lexer.value()
    if (name(prev) === 'WMode') mode = token
    const op = token && typeof token === 'object' && 'op' in token ? token.op : ''
    if (op === 'usecmap') base = prev
    if (/^begin(codespacerange|cidchar|cidrange|bfchar|bfrange)$/u.test(op)) {
      const n = integer(prev)
      bound(n <= 32768)
      for (let i = 0; i < n; i++) {
        const first = code(lexer.value())
        const last = op.endsWith('range') ? code(lexer.value()) : first
        if (last < first || Math.floor(first / 2 ** 32) !== Math.floor(last / 2 ** 32)) bad()
        if (op === 'begincodespacerange') {
          bound(spaces.length < 256)
          spaces.push({ first, last, value: 0 })
          continue
        }
        const dest = lexer.value()
        if (op.startsWith('begincid')) {
          const cid = integer(dest)
          if (cid + last - first > 65535) bad()
          add(first, last, cid)
        } else if (Array.isArray(dest)) {
          if (dest.length !== last - first + 1) bad()
          for (const [j, item] of dest.entries()) add(first + j, first + j, string(item))
        } else add(first, last, string(dest))
      }
    }
    prev = token
  }
  const parent = base ? await readMap(file, base, depth + 1, room) : undefined
  entries.sort((a, b) => a.first - b.first)
  for (let i = 1; i < entries.length; i++)
    if ((entries[i - 1]?.last ?? 0) >= (entries[i]?.first ?? 0)) bad()
  const find = (key: number) => {
    const range = entries[lowerBound(entries.length, (i) => entries[i]?.last ?? 0, key)]
    return range && key >= range.first ? range : undefined
  }
  return {
    ...(parent?.collection && { collection: parent.collection }),
    ...(parent?.decode && {
      decode(c: number, size: number) {
        if (!find(c + size * 2 ** 32)) return parent.decode?.(c, size)
      },
    }),
    vertical: mode === 1 || (mode === null && !!parent?.vertical),
    missing: !!parent?.missing || (!entries.length && !parent),
    accepts(c, size) {
      const key = c + size * 2 ** 32
      for (const space of spaces) if (key >= space.first && key <= space.last) return true
      return (!spaces.length && !!find(key)) || !!parent?.accepts(c, size)
    },
    get(c, size) {
      const key = c + size * 2 ** 32
      const range = find(key)
      if (!range) return parent?.get(c, size)
      const offset = key - range.first
      return typeof range.value === 'string' ? increment(range.value, offset) : range.value + offset
    },
  }
}
