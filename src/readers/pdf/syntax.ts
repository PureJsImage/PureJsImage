import { invalidInput, limitExceeded } from '../../errors.ts'
import { Turns } from '../../turns.ts'

export type Dict = Map<string, Value>
export interface Stream {
  dict: Dict
  id: number
  gen: number
  start: number
  inline?: Uint8Array
}
export type Value =
  | null
  | boolean
  | number
  | Uint8Array
  | { name: string }
  | { ref: number; gen: number }
  | { op: string }
  | Dict
  | Stream
  | Value[]
export const name = (v?: Value) => (v && typeof v === 'object' && 'name' in v ? v.name : undefined)
export const stream = (v?: Value) => (v && typeof v === 'object' && 'dict' in v ? v : undefined)
export function bad(): never {
  throw invalidInput('Invalid PDF structure. Save a new copy with a PDF program.')
}
export function bound(ok: boolean) {
  if (!ok) throw limitExceeded('PDF exceeds the size or work limit. Split it into smaller files.')
}
export function integer(v?: Value, min = 0) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) bad()
  return v
}
export function dict(v?: Value) {
  if (!(v instanceof Map)) bad()
  return v
}
export const space = (x: number) =>
  x === 0 || x === 9 || x === 10 || x === 12 || x === 13 || x === 32
const stop = (x: number) =>
  space(x) ||
  x === 37 ||
  x === 47 ||
  x === 40 ||
  x === 41 ||
  x === 60 ||
  x === 62 ||
  x === 91 ||
  x === 93 ||
  x === 123 ||
  x === 125
export function ascii(b: Uint8Array, p: number, end: number) {
  let s = ''
  for (; p < end && p < b.length; p++) s += String.fromCharCode(b[p] ?? 0)
  return s
}
export function hex(b: Uint8Array, start = 0, end = b.length) {
  const out = new Uint8Array(Math.ceil((end - start) / 2))
  let n = 0
  for (let i = start; i < end; i++) {
    const c = b[i] ?? 0
    if (space(c)) continue
    if (c === 62) break
    const d =
      c >= 48 && c <= 57 ? c - 48 : (c | 32) >= 97 && (c | 32) <= 102 ? (c | 32) - 87 : bad()
    if (n & 1) out[n >> 1] = (out[n >> 1] ?? 0) + d
    else out[n >> 1] = d << 4
    n++
  }
  return out.subarray(0, Math.ceil(n / 2))
}
export class Budget {
  tokens = 16_000_000
  inline = 16 << 20
  bytes = 512 * 1024 * 1024
  objects = 200_000
  /** Streams to decompress. A small one costs as much as thousands of bytes. */
  streams = 100_000
  /** Long loops ask it when to let other work go first. */
  turns: Turns
  constructor(signal?: AbortSignal) {
    this.turns = new Turns(signal)
  }
  charge(n: number) {
    this.bytes -= n
    bound(this.bytes >= 0 && n >= 0)
  }
}
export class Lexer {
  b: Uint8Array
  p: number
  budget: Budget
  /** Bytes of memory that the values can take. The sizes are estimates. */
  room = Infinity
  constructor(b: Uint8Array, budget: Budget, p = 0) {
    this.b = b
    this.p = p
    this.budget = budget
  }
  skip() {
    const { b } = this
    const start = this.p
    while (this.p < b.length) {
      if (space(b[this.p] ?? 0)) this.p++
      else if (b[this.p] === 37) {
        while (this.p < b.length && b[this.p] !== 10 && b[this.p] !== 13) this.p++
      } else break
    }
    this.budget.charge(this.p - start)
  }
  word() {
    this.skip()
    const start = this.p
    while (this.p < this.b.length && !stop(this.b[this.p] ?? 0)) {
      this.p++
      bound(this.p - start <= 4096)
    }
    if (start === this.p) bad()
    this.budget.charge(this.p - start)
    return ascii(this.b, start, this.p)
  }
  uint() {
    const s = this.word()
    return /^\d+$/u.test(s) ? integer(Number(s)) : bad()
  }
  onString?: (value: Uint8Array) => void
  private literal() {
    const { b } = this
    const start = ++this.p
    let depth = 1
    while (this.p < b.length && depth) {
      const x = b[this.p++]
      if (x === 92) this.p++
      else if (x === 40) depth++
      else if (x === 41) depth--
      bound(depth < 64 && this.p - start <= 1 << 20)
    }
    if (depth) bad()
    this.budget.charge(this.p - start)
    this.keep(256 + this.p - start)
    const out = new Uint8Array(this.p - start - 1)
    let n = 0
    for (let i = start; i < this.p - 1; i++) {
      let c = b[i] ?? 0
      if (c === 92) {
        c = b[++i] ?? 0
        if (c === 10 || c === 13) {
          if (c === 13 && b[i + 1] === 10) i++
          continue
        }
        if (c >= 48 && c <= 55) {
          c -= 48
          for (let j = 0; j < 2 && (b[i + 1] ?? 0) >= 48 && (b[i + 1] ?? 0) <= 55; j++)
            c = c * 8 + (b[++i] ?? 0) - 48
        } else
          c = c === 110 ? 10 : c === 114 ? 13 : c === 116 ? 9 : c === 98 ? 8 : c === 102 ? 12 : c
      } else if (c === 13) {
        if (b[i + 1] === 10) i++
        c = 10
      }
      out[n++] = c
    }
    return out.subarray(0, n)
  }
  private keep(bytes: number) {
    this.room -= bytes
    bound(this.room >= 0)
  }
  /** Most numbers are no reference. Look for the R before making a string of the next bytes. */
  private reference() {
    const { b } = this
    let p = this.p
    while (b[p] === 32 || space(b[p] ?? 1)) p++
    const digits = p
    while ((b[p] ?? 0) >= 48 && (b[p] ?? 0) <= 57) p++
    if (p === digits) return false
    while (b[p] === 32 || space(b[p] ?? 1)) p++
    return b[p] === 82
  }
  value(depth = 0): Value {
    bound(depth < 48 && --this.budget.tokens >= 0)
    this.skip()
    const { b } = this,
      c = b[this.p]
    if (c === 40) {
      const value = this.literal()
      this.onString?.(value)
      return value
    }
    if (c === 47) {
      this.p++
      const s = this.p
      while (this.p < b.length && !stop(b[this.p] ?? 0)) {
        this.p++
        bound(this.p - s <= 1024)
      }
      this.budget.charge(this.p - s)
      this.keep(96 + this.p - s)
      return {
        name: ascii(b, s, this.p).replace(/#([\da-f]{2})/giu, (_: string, h: string) =>
          String.fromCharCode(Number.parseInt(h, 16)),
        ),
      }
    }
    if (c === 60 && b[this.p + 1] !== 60) {
      const start = ++this.p
      while (this.p < b.length && b[this.p] !== 62) {
        this.p++
        bound(this.p - start <= 2 << 20)
      }
      if (this.p >= b.length) bad()
      this.budget.charge(this.p - start)
      this.keep(256 + this.p - start)
      const value = hex(b, start, this.p++)
      this.onString?.(value)
      return value
    }
    if (c === 60) {
      this.p += 2
      const d: Dict = new Map()
      this.keep(224)
      for (;;) {
        this.skip()
        if (b[this.p] === 62 && b[this.p + 1] === 62) {
          this.p += 2
          return d
        }
        const key = name(this.value(depth + 1)) ?? bad()
        d.set(key, this.value(depth + 1))
        this.keep(48)
        bound(d.size <= 16384)
      }
    }
    if (c === 91) {
      this.p++
      const a: Value[] = []
      this.keep(160)
      for (;;) {
        this.skip()
        if (b[this.p] === 93) {
          this.p++
          return a
        }
        bound(a.length < 100000)
        a.push(this.value(depth + 1))
      }
    }
    const w = this.word()
    this.keep(48)
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(w)) {
      const n = Number(w)
      if (!Number.isFinite(n)) bad()
      if (this.reference() && /^\d+$/u.test(w)) {
        const match = /^\s+(\d+)\s+R(?=$|[\s/<>[\]()])/u.exec(ascii(b, this.p, this.p + 26))
        if (match) {
          this.p += match[0].length
          return { ref: integer(n), gen: integer(Number(match[1])) }
        }
      }
      return n
    }
    return w === 'true' ? true : w === 'false' ? false : w === 'null' ? null : { op: w }
  }
}
