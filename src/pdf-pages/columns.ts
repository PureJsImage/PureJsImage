import type { Letter } from './words.ts'

// Find a gutter shared by several lines. A heading across it ends the current columns.
export function columns(rows: Letter[][], depth = 0): Letter[][] {
  if (rows.length < 2 || depth === 3) return rows
  // Keep rows of numbers together, including invoice lines and their headings.
  const table = new Set<Letter[]>()
  for (const [i, row] of rows.entries()) {
    let numbers = 0
    for (const word of row) if (/\d/u.test(word.text)) numbers++
    if (numbers >= 2 && numbers * 3 >= row.length) {
      table.add(row)
      const header = rows[i - 1]
      if (header && row.length === header.length && row.length > 2) table.add(header)
    }
  }
  let left = Infinity,
    right = -Infinity
  for (const row of rows)
    for (const w of row) {
      left = Math.min(left, w.start)
      right = Math.max(right, w.end)
    }
  const unit = (right - left) / 128
  if (!(unit > 0)) return rows
  const votes = new Int32Array(129)
  for (const row of rows) {
    if (table.has(row)) continue
    // Scans can have nearly an em between ordinary words.
    let wide = 0
    for (const [i, word] of row.entries()) {
      const before = row[i - 1]
      if (before && word.start - before.end > 0.55 * word.size) wide++
    }
    const threshold = wide >= 3 && wide * 2 >= row.length ? 1.6 : 0.84
    let end = -Infinity
    for (const w of row) {
      if (end !== -Infinity && w.start - end > threshold * w.size) {
        const i = Math.ceil((end - left) / unit),
          j = Math.floor((w.start - left) / unit)
        if (i <= j) {
          votes[i] = (votes[i] ?? 0) + 1
          votes[j + 1] = (votes[j + 1] ?? 0) - 1
        }
      }
      end = Math.max(end, w.end)
    }
  }
  let best = 0,
    cut = 0,
    n = 0
  for (let i = 0; i < 128; i++) {
    n += votes[i] ?? 0
    if (
      i >= 20 &&
      i <= 108 &&
      (n > best || (n === best && Math.abs(i - 64) < Math.abs(cut - 64)))
    ) {
      best = n
      cut = i
    }
  }
  if (best < Math.max(2, rows.length * 0.18)) return rows
  const x = left + unit * cut
  const out: Letter[][] = []
  let a: Letter[][] = [],
    b: Letter[][] = []
  function flush() {
    for (const side of [a, b]) for (const row of columns(side, depth + 1)) out.push(row)
    a = []
    b = []
  }
  for (const [i, row] of rows.entries()) {
    const first = row[0],
      prev = rows[i - 1]?.[0],
      next = rows[i + 1]?.[0]
    // An isolated header or footer belongs outside both columns.
    const isolated =
      first &&
      (!prev || first.base - prev.base > 2 * Math.min(first.size, prev.size)) &&
      (!next || next.base - first.base > 2 * Math.min(first.size, next.size))
    const l = row.filter((w) => w.start < x),
      r = row.slice(l.length)
    const gap = (r[0]?.start ?? Infinity) - (l.at(-1)?.end ?? -Infinity)
    if (
      (isolated && (!l.length || !r.length)) ||
      (l.length && r.length && (table.has(row) || gap < 0.84 * (r[0]?.size ?? 0))) ||
      row.some((w) => w.start < x && w.end > x)
    ) {
      flush()
      out.push(row)
    } else {
      if (l.length) a.push(l)
      if (r.length) b.push(r)
    }
  }
  flush()
  return out
}
