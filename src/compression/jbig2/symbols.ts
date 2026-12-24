import { Bitmap, type Budget, bad, bound, type Input } from './core.ts'
import { symbolTable, type Table } from './huffman.ts'
import { Codes } from './integers.ts'
import { generic, mmr, offsets, refine } from './regions.ts'

export interface Dictionary {
  symbols: Bitmap[]
  retained?: { gb: Uint8Array; gr: Uint8Array; t: number; rt: number }
}
function collect(b: Budget, dicts: Dictionary[]) {
  const symbols: Bitmap[] = []
  for (const d of dicts) {
    b.reserve(d.symbols.length * 8)
    bound(symbols.length + d.symbols.length <= 65536)
    for (const symbol of d.symbols) symbols.push(symbol)
  }
  return symbols
}

function textTables(c: Codes, f: number) {
  if (f & 0x8000) bad()
  const fs = f & 3,
    ds = (f >> 2) & 3,
    dt = (f >> 4) & 3
  if (fs === 2) bad()
  c.table('FS', fs === 3 ? 0 : 6 + fs)
  c.table('DS', ds === 3 ? 0 : 8 + ds)
  c.table('DT', dt === 3 ? 0 : 11 + dt)
  for (const [i, key] of ['RDW', 'RDH', 'RDX', 'RDY'].entries()) {
    const k = (f >> (6 + i * 2)) & 3
    if (k === 2) bad()
    c.table(key, k === 3 ? 0 : 14 + k)
  }
  c.table('RSIZE', f & 16384 ? 0 : 1)
}

export function textRegion(
  b: Budget,
  r: Input,
  w: number,
  h: number,
  dicts: Dictionary[],
  tables: Table[],
) {
  const f = r.u16(),
    huff = !!(f & 1),
    hf = huff ? r.u16() : 0
  const a = offsets(r, f & 2 && !(f & 32768) ? 2 : 0)
  const n = r.u32()
  const symbols = collect(b, dicts)
  const c = new Codes(b, r, huff, symbols.length, tables)
  if (huff) {
    textTables(c, hf)
    c.tables.set('ID', symbolTable(b, r, symbols.length))
  }
  return text(c, w, h, symbols, n, f, a, c.state('GR', 8192))
}

// 6.4.5. S runs along the strip and T selects a row within it.
function text(
  c: Codes,
  w: number,
  h: number,
  symbols: Bitmap[],
  n: number,
  f: number,
  a: Int16Array,
  gr: Uint8Array,
) {
  const b = c.b
  b.spend(64 * n)
  const out = new Bitmap(b, w, h, (f >> 9) & 1)
  const log = (f >> 2) & 3,
    strips = 1 << log,
    corner = (f >> 4) & 3,
    transpose = !!(f & 64)
  const offset = (f << 17) >> 27
  let t = -c.value('DT') * strips,
    first = 0,
    count = 0
  while (count < n) {
    t += c.value('DT') * strips
    first += c.value('FS')
    bound(Number.isSafeInteger(t) && Number.isSafeInteger(first))
    let s = first
    for (;;) {
      if (++count > n) bad('too many text instances')
      const within = log ? (c.mq ? c.value('IT') : c.input.bits(log)) : 0
      if (within < 0 || within >= strips) bad('a text position outside its strip')
      const row = t + within
      const id = c.id()
      let symbol = symbols[id] ?? bad('an unknown symbol')
      const indicator = f & 2 ? (c.mq ? c.value('RI') : c.input.bits(1)) : 0
      if (indicator !== 0 && indicator !== 1) bad('an invalid refinement flag')
      if (indicator) {
        const dw = c.value('RDW'),
          dh = c.value('RDH')
        const dx = c.value('RDX') + Math.floor(dw / 2),
          dy = c.value('RDY') + Math.floor(dh / 2)
        symbol = refine(
          b,
          c.refinement(),
          gr,
          symbol.w + dw,
          symbol.h + dh,
          f >> 15,
          a,
          symbol,
          dx,
          dy,
        )
      }
      const right = corner >= 2,
        bottom = !(corner & 1)
      const advance = transpose ? symbol.h - 1 : symbol.w - 1
      const before = transpose ? bottom : right
      if (before) s += advance
      const x = (transpose ? row : s) - (right ? symbol.w - 1 : 0)
      const y = (transpose ? s : row) - (bottom ? symbol.h - 1 : 0)
      out.draw(b, symbol, x, y, (f >> 7) & 3)
      if (!before) s += advance
      const ds = c.next('DS')
      if (ds === null) break
      s += ds + offset
      bound(Number.isSafeInteger(s))
    }
  }
  return out
}

export function dictionary(b: Budget, r: Input, dicts: Dictionary[], tables: Table[]): Dictionary {
  const f = r.u16(),
    huff = !!(f & 1),
    agg = !!(f & 2),
    t = (f >> 10) & 3,
    rt = (f >> 12) & 1
  if (f & 0xe000) bad()
  const a = offsets(r, huff ? 0 : t ? 1 : 4),
    ra = offsets(r, agg && !rt ? 2 : 0)
  const exported = r.u32(),
    n = r.u32()
  b.symbols -= n
  bound(b.symbols >= 0)
  const all = collect(b, dicts)
  const total = all.length + n
  bound(total <= 65536)
  if (exported > total) bad('too many exported symbols')
  b.reserve(8 * exported)
  const c = new Codes(b, r, huff, total, tables)
  if (huff) {
    const dh = (f >> 2) & 3,
      dw = (f >> 4) & 3
    if (dh === 2 || dw === 2) bad()
    c.table('DH', dh === 3 ? 0 : 4 + dh)
    c.table('DW', dw === 3 ? 0 : 2 + dw)
    c.table('BMSIZE', f & 64 ? 0 : 1)
    c.table('AI', f & 128 ? 0 : 1)
    c.table('EX', 1)
    textTables(c, 0)
  }
  const gb = c.state('GB', [65536, 8192, 1024, 1024][t]),
    gr = c.state('GR', 8192)
  if (f & 256) {
    const prev = dicts.at(-1)?.retained
    if (!prev || prev.t !== t || prev.rt !== rt) bad('missing dictionary contexts')
    gb.set(prev.gb)
    gr.set(prev.gr)
  }
  let height = 0,
    decoded = 0
  while (decoded < n) {
    height += c.value('DH')
    let width = 0,
      sum = 0
    const widths: number[] = []
    const start = decoded
    for (;;) {
      const dw = c.next('DW')
      if (dw === null) break
      if (++decoded > n) bad('too many symbols')
      width += dw
      if (width <= 0 || height <= 0) bad('an empty symbol')
      b.area -= width * height
      bound(b.area >= 0)
      if (agg) {
        const count = c.value('AI')
        if (count < 1) bad('an empty aggregate')
        if (count === 1) {
          const src = all[c.id()] ?? bad('an unknown refinement symbol')
          const x = c.value('RDX'),
            y = c.value('RDY')
          all.push(refine(b, c.refinement(), gr, width, height, rt, ra, src, x, y))
        } else all.push(text(c, width, height, all, count, (rt << 15) | 18, ra, gr))
      } else if (c.mq) all.push(generic(b, c.mq, gb, width, height, t, a))
      else {
        widths.push(width)
        sum += width
      }
    }
    if (start === decoded) bad('an empty height class')
    if (widths.length) {
      const size = c.value('BMSIZE')
      r.align()
      const sheet = size
        ? mmr(b, sum, height, r.take(size))
        : new Bitmap(b, sum, height, 0, r.take(Math.ceil(sum / 8) * height))
      let x = 0
      for (const w of widths) {
        const symbol = new Bitmap(b, w, height)
        symbol.draw(b, sheet, -x, 0, 4)
        all.push(symbol)
        x += w
      }
    }
  }
  const symbols: Bitmap[] = []
  let take = false
  let runs = 0
  for (let i = 0; i < total; ) {
    if (++runs > 2 * total + 1) bad('too many empty export runs')
    const run = c.value('EX')
    if (run < 0 || run > total - i || (take && run > exported - symbols.length))
      bad('an invalid export run')
    if (take) for (let j = 0; j < run; j++) symbols.push(all[i + j] ?? bad())
    i += run
    take = !take
  }
  if (symbols.length !== exported) bad('a wrong export count')
  return f & 512 ? { symbols, retained: { gb, gr, t, rt } } : { symbols }
}
