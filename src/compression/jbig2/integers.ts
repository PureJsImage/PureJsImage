import { arithmetic, type Budget, bad, type Input, type MQ } from './core.ts'
import { standard, type Table } from './huffman.ts'

const base = [0, 4, 20, 84, 340, 4436]
const widths = [2, 4, 6, 8, 12, 32]

// Annex A. After eight bits the context keeps a leading one and the
// last eight decisions, including the sign and length prefix.
export class Codes {
  input: Input
  mq: MQ | undefined
  states = new Map<string, Uint8Array>()
  tables = new Map<string, Table>()
  custom: Table[]
  b: Budget
  idBits: number
  constructor(b: Budget, r: Input, huffman: boolean, count: number, custom: Table[]) {
    this.b = b
    this.input = r
    this.custom = custom
    this.idBits = Math.ceil(Math.log2(Math.max(1, count)))
    if (!huffman) this.mq = arithmetic(r.rest())
  }
  table(name: string, index: number) {
    this.tables.set(
      name,
      (index === 0 ? this.custom.shift() : standard[index]) ?? bad('a missing Huffman table'),
    )
  }
  state(name: string, size = 512) {
    let s = this.states.get(name)
    if (!s) {
      this.b.reserve(size)
      s = new Uint8Array(size)
      this.states.set(name, s)
    }
    return s
  }
  id() {
    const mq = this.mq
    if (!mq) {
      const table = this.tables.get('ID')
      return table ? (table.read(this.input) ?? bad()) : this.input.bits(Math.max(1, this.idBits))
    }
    const c = this.state('ID', 2 ** this.idBits)
    let v = 1
    for (let i = 0; i < this.idBits; i++) v = v * 2 + mq.read(c, v)
    return v - 2 ** this.idBits
  }
  next(name: string) {
    const mq = this.mq
    if (!mq) return (this.tables.get(name) ?? bad()).read(this.input)
    const c = this.state(name)
    const sign = mq.read(c, 1)
    let prev = 2 + sign,
      k = 0
    while (k < 5) {
      const more = mq.read(c, prev)
      prev = prev * 2 + more
      if (!more) break
      k++
    }
    let v = 0
    for (let i = widths[k] ?? 0; i > 0; i--) {
      const bit = mq.read(c, prev)
      v = v * 2 + bit
      prev = ((prev * 2) & 511) | (prev & 256) | bit
    }
    v += base[k] ?? 0
    return sign ? (v ? -v : null) : v
  }
  value(name: string) {
    return this.next(name) ?? bad('an unexpected end of a run')
  }
  refinement() {
    if (this.mq) return this.mq
    const size = this.value('RSIZE')
    this.input.align()
    return arithmetic(this.input.take(size))
  }
}
