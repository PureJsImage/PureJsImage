import { type Budget, bad, bound, type Input } from './core.ts'

// Annex B. Each line gives prefix length, range length and range low.
// A negative length counts down. An omitted range ends a run.
type Line = [number, number, number] | [number]
export class Table {
  lines: Line[]
  first = new Float64Array(33)
  start = new Uint32Array(34)
  max = 0
  constructor(lines: Line[]) {
    this.lines = lines.filter((row) => row[0]).sort((a, b) => a[0] - b[0])
    let code = 0,
      i = 0
    for (let n = 1; n <= 32; n++) {
      this.first[n] = code
      this.start[n] = i
      while (this.lines[i]?.[0] === n) {
        i++
        code++
        this.max = n
      }
      if (code > 2 ** n) bad('an oversubscribed Huffman table')
      code *= 2
    }
    this.start[33] = i
    if (i !== this.lines.length) bad('a long Huffman prefix')
  }
  read(r: Input) {
    let code = 0
    for (let n = 1; n <= this.max; n++) {
      code = code * 2 + r.bits(1)
      const index = code - (this.first[n] ?? 0) + (this.start[n] ?? 0)
      if (index < (this.start[n + 1] ?? 0)) {
        const line = this.lines[index] ?? bad()
        if (line.length === 1) return null
        const [, len, low] = line
        return len < 0 ? low - r.bits(-len) : low + r.bits(len)
      }
    }
    return bad('an unknown Huffman code')
  }
}

export function customTable(b: Budget, r: Input) {
  const flags = r.byte(),
    p = 1 + ((flags >> 1) & 7),
    q = 1 + ((flags >> 4) & 7)
  const low = r.u32() | 0,
    high = r.u32() | 0
  if (low >= high || flags & 128) bad('invalid Huffman limits')
  const rows: Line[] = []
  for (let v = low; v < high; ) {
    const n = r.bits(p),
      len = r.bits(q)
    bound(rows.length < 4096 && len <= 32)
    b.reserve(96)
    rows.push([n, len, v])
    v += 2 ** len
  }
  rows.push([r.bits(p), -32, low - 1], [r.bits(p), 32, high])
  if (flags & 1) rows.push([r.bits(p)])
  return new Table(rows)
}
export function symbolTable(b: Budget, r: Input, count: number) {
  b.reserve(96 * count)
  const runs = new Table(Array.from({ length: 35 }, (_, i): Line => [r.bits(4), 0, i]))
  const lines: Line[] = []
  let last = 0
  while (lines.length < count) {
    const k = runs.read(r) ?? bad()
    if (k === 32 && !lines.length) bad()
    if (k !== 32) last = k > 32 ? 0 : k
    const run = k === 32 ? r.bits(2) + 3 : k === 33 ? r.bits(3) + 3 : k === 34 ? r.bits(7) + 11 : 1
    if (run + lines.length > count) bad('too many symbol codes')
    for (let i = 0; i < run; i++) lines.push([last, 0, lines.length])
  }
  r.align()
  return new Table(lines)
}

export const standard = [
  undefined,
  new Table([
    [1, 4, 0],
    [2, 8, 16],
    [3, 16, 272],
    [3, 32, 65808],
  ]),
  new Table([[1, 0, 0], [2, 0, 1], [3, 0, 2], [4, 3, 3], [5, 6, 11], [6, 32, 75], [6]]),
  new Table([
    [8, 8, -256],
    [1, 0, 0],
    [2, 0, 1],
    [3, 0, 2],
    [4, 3, 3],
    [5, 6, 11],
    [8, -32, -257],
    [7, 32, 75],
    [6],
  ]),
  new Table([
    [1, 0, 1],
    [2, 0, 2],
    [3, 0, 3],
    [4, 3, 4],
    [5, 6, 12],
    [5, 32, 76],
  ]),
  new Table([
    [7, 8, -255],
    [1, 0, 1],
    [2, 0, 2],
    [3, 0, 3],
    [4, 3, 4],
    [5, 6, 12],
    [7, -32, -256],
    [6, 32, 76],
  ]),
  new Table([
    [5, 10, -2048],
    [4, 9, -1024],
    [4, 8, -512],
    [4, 7, -256],
    [5, 6, -128],
    [5, 5, -64],
    [4, 5, -32],
    [2, 7, 0],
    [3, 7, 128],
    [3, 8, 256],
    [4, 9, 512],
    [4, 10, 1024],
    [6, -32, -2049],
    [6, 32, 2048],
  ]),
  new Table([
    [4, 9, -1024],
    [3, 8, -512],
    [4, 7, -256],
    [5, 6, -128],
    [5, 5, -64],
    [4, 5, -32],
    [4, 5, 0],
    [5, 5, 32],
    [5, 6, 64],
    [4, 7, 128],
    [3, 8, 256],
    [3, 9, 512],
    [3, 10, 1024],
    [5, -32, -1025],
    [5, 32, 2048],
  ]),
  new Table([
    [8, 3, -15],
    [9, 1, -7],
    [8, 1, -5],
    [9, 0, -3],
    [7, 0, -2],
    [4, 0, -1],
    [2, 1, 0],
    [5, 0, 2],
    [6, 0, 3],
    [3, 4, 4],
    [6, 1, 20],
    [4, 4, 22],
    [4, 5, 38],
    [5, 6, 70],
    [5, 7, 134],
    [6, 7, 262],
    [7, 8, 390],
    [6, 10, 646],
    [9, -32, -16],
    [9, 32, 1670],
    [2],
  ]),
  new Table([
    [8, 4, -31],
    [9, 2, -15],
    [8, 2, -11],
    [9, 1, -7],
    [7, 1, -5],
    [4, 1, -3],
    [3, 1, -1],
    [3, 1, 1],
    [5, 1, 3],
    [6, 1, 5],
    [3, 5, 7],
    [6, 2, 39],
    [4, 5, 43],
    [4, 6, 75],
    [5, 7, 139],
    [5, 8, 267],
    [6, 8, 523],
    [7, 9, 779],
    [6, 11, 1291],
    [9, -32, -32],
    [9, 32, 3339],
    [2],
  ]),
  new Table([
    [7, 4, -21],
    [8, 0, -5],
    [7, 0, -4],
    [5, 0, -3],
    [2, 2, -2],
    [5, 0, 2],
    [6, 0, 3],
    [7, 0, 4],
    [8, 0, 5],
    [2, 6, 6],
    [5, 5, 70],
    [6, 5, 102],
    [6, 6, 134],
    [6, 7, 198],
    [6, 8, 326],
    [6, 9, 582],
    [6, 10, 1094],
    [7, 11, 2118],
    [8, -32, -22],
    [8, 32, 4166],
    [2],
  ]),
  new Table([
    [1, 0, 1],
    [2, 1, 2],
    [4, 0, 4],
    [4, 1, 5],
    [5, 1, 7],
    [5, 2, 9],
    [6, 2, 13],
    [7, 2, 17],
    [7, 3, 21],
    [7, 4, 29],
    [7, 5, 45],
    [7, 6, 77],
    [7, 32, 141],
  ]),
  new Table([
    [1, 0, 1],
    [2, 0, 2],
    [3, 1, 3],
    [5, 0, 5],
    [5, 1, 6],
    [6, 1, 8],
    [7, 0, 10],
    [7, 1, 11],
    [7, 2, 13],
    [7, 3, 17],
    [7, 4, 25],
    [8, 5, 41],
    [8, 32, 73],
  ]),
  new Table([
    [1, 0, 1],
    [3, 0, 2],
    [4, 0, 3],
    [5, 0, 4],
    [4, 1, 5],
    [3, 3, 7],
    [6, 1, 15],
    [6, 2, 17],
    [6, 3, 21],
    [6, 4, 29],
    [6, 5, 45],
    [7, 6, 77],
    [7, 32, 141],
  ]),
  new Table([
    [3, 0, -2],
    [3, 0, -1],
    [1, 0, 0],
    [3, 0, 1],
    [3, 0, 2],
  ]),
  new Table([
    [7, 4, -24],
    [6, 2, -8],
    [5, 1, -4],
    [4, 0, -2],
    [3, 0, -1],
    [1, 0, 0],
    [3, 0, 1],
    [4, 0, 2],
    [5, 1, 3],
    [6, 2, 5],
    [7, 4, 9],
    [7, -32, -25],
    [7, 32, 25],
  ]),
]
