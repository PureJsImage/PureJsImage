import { formRows, gutter } from './form-rows.ts'
import { isUnit } from './units.ts'
import type { Letter } from './words.ts'

const value = /[\d✓✔✗∼…☐☑☒]/u

// A narrow table can share a baseline with ordinary prose in the next column.
// Without a label of its own, the numbers belong to the text beside them.
function besideText(numbers: Letter[], text: Letter[]) {
  return (
    text.length >= 3 &&
    numbers.length >= 3 &&
    numbers.some((w) => !value.test(w.text)) &&
    !text.some((w) => value.test(w.text)) &&
    numbers.filter((w) => value.test(w.text)).length >= 3
  )
}

function cells(row: Letter[]) {
  let count = row.length ? 1 : 0
  for (const [i, word] of row.entries()) {
    const before = row[i - 1]
    if (before && word.start - before.end > gutter * word.size) count++
  }
  return count
}

// Short pairs that repeat at the same stops are often a list of fields.
// Require a value or a colon. Two blocks of prose can share every baseline.
function fields(rows: Letter[][], table: Set<Letter[]>) {
  let start = 0
  let left = -Infinity,
    right = -Infinity
  for (const [i, row] of rows.entries()) {
    const first = row[0]
    if (!first || row.length > 8 || cells(row) !== 2) {
      start = i + 1
      continue
    }
    const split = row.findIndex(
      (word, k) => word.start - (row[k - 1]?.end ?? Infinity) > gutter * word.size,
    )
    const label = row[split - 1],
      amount = row[split]
    if (
      !amount ||
      !label ||
      // A hyphen at the end of a line is prose that goes on below.
      /\p{L}[-\u00ad\u2010]$/u.test(label.text) ||
      row.length - split > 3 ||
      Math.abs(amount.base - label.base) > 0.15 * first.size ||
      !(label.text.endsWith(':') || /^[-+−$€£]?\d/u.test(amount.text))
    ) {
      start = i + 1
      continue
    }
    if (row.length === split + 2 && isUnit(row[split + 1]?.text ?? '')) table.add(row)
    if (
      start === i ||
      Math.max(Math.abs(first.start - left), Math.abs(amount.start - right)) > first.size
    ) {
      start = i
      left = first.start
      right = amount.start
    } else if (i - start >= 2) {
      table.add(row)
      if (i - start === 2) for (const previous of rows.slice(start, i)) table.add(previous)
    }
  }
}

// Find a gutter shared by several lines. A heading across it ends the current columns.
export function columns(rows: Letter[][], depth = 0, batch = false): Letter[][] {
  if (rows.length < 2 || depth === 3) return rows
  // Keep values together even when a long cell makes the row mostly words.
  const table = new Set<Letter[]>()
  for (const [i, row] of rows.entries()) {
    let count = 0
    for (const word of row) if (value.test(word.text)) count++
    const header = rows[i - 1]
    const amount = row.at(-1),
      before = row.at(-2)
    const aligned =
      header &&
      table.has(header) &&
      row[0] &&
      header[0] &&
      Math.abs(row[0].start - header[0].start) < row[0].size
    if (
      (batch &&
        count >= 2 &&
        before &&
        isUnit(before.text) &&
        amount &&
        /^[+−-]?\d[\d,.]*%?$/u.test(amount.text) &&
        row.length <= 10 &&
        cells(row) === 3 &&
        amount.start - before.end > gutter * amount.size) ||
      (count === 1 &&
        amount &&
        before &&
        amount.start - before.end > gutter * amount.size &&
        /^[+−-]?\d[\d,.]*%?$/u.test(amount.text) &&
        cells(row) === 2) ||
      // Two columns of prose can hold four numbers on one line, but only two cells.
      (count >= 2 &&
        (aligned ||
          (cells(row) > 2
            ? count >= 4 || count * 3 >= row.length
            : count * (row.length < 8 ? 3 : 2) >= row.length))) ||
      (row.length >= 3 && row.every((w) => /^[A-Z]$/u.test(w.text)))
    ) {
      table.add(row)
      const wide = cells(row)
      if (header && (row.length === header.length || (wide > 2 && wide === cells(header))))
        table.add(header)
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
    const threshold = wide >= 3 && wide * 2 >= row.length ? 1.6 : gutter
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
  // Decide which columns exist before pairing individual rows. Removing their votes
  // can join unrelated paragraphs on the other side of the page.
  if (batch) fields(rows, table)
  const form = batch ? formRows(rows) : undefined
  const x = left + unit * cut
  const out: Letter[][] = []
  let a: Letter[][] = [],
    b: Letter[][] = []
  function flush() {
    for (const side of [a, b]) for (const row of columns(side, depth + 1, batch)) out.push(row)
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
      form?.has(row) ||
      (isolated && (!l.length || !r.length)) ||
      (l.length &&
        r.length &&
        ((table.has(row) && !besideText(l, r) && !besideText(r, l)) ||
          gap < gutter * (r[0]?.size ?? 0))) ||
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
