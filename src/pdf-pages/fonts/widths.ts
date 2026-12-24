import type { File } from '../../readers/pdf/file.ts'
import { bad, bound, type Dict, integer, type Value } from '../../readers/pdf/syntax.ts'

export function number(v: Value | null | undefined, fallback: number) {
  if (v == null) return fallback
  if (typeof v !== 'number' || !(Math.abs(v) <= 1e7)) bad()
  return v
}

export function widths(file: File, font: Dict, key: 'W' | 'W2') {
  const list = file.get(font.get(key))
  if (!list) return
  if (!Array.isArray(list)) bad()
  const size = key === 'W' ? 1 : 3
  const values = new Float64Array(65536 * size).fill(Number.NaN)
  let remaining = 131072
  for (let p = 0; p < list.length; ) {
    const first = integer(file.get(list[p++]))
    const next = file.get(list[p++])
    const items = Array.isArray(next) ? next : undefined
    const last = items ? first + items.length / size - 1 : integer(next)
    remaining -= last - first + 1
    bound(Number.isInteger(last) && first <= last && last <= 65535 && remaining >= 0)
    for (let i = first; i <= last; i++) {
      for (let j = 0; j < size; j++) {
        const v = file.get(items ? items[(i - first) * size + j] : list[p + j])
        if (typeof v !== 'number') bad()
        values[i * size + j] = number(v, 0) / 1000
      }
    }
    if (!items) p += size
  }
  return values
}
