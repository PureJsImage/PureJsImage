import type { Letter } from './words.ts'

/**
 * A scan can give each word a horizontal box even when a row slopes. Measure between
 * distant words in reading order. Close neighbors give a poor angle after rounding.
 * Work along the writing direction, so the same calculation works on a sideways page.
 */
export function alignRows(group: Letter[]) {
  if (group.length < 3) return
  const first = group[0]
  if (!first) return
  // Two level fragments at different heights are not a tilted line.
  const other = group.find((w) => Math.abs(first.base - w.base) > 0.01 * first.size)
  if (
    !other ||
    !group.some(
      (w) =>
        Math.min(Math.abs(w.base - first.base), Math.abs(w.base - other.base)) > 0.01 * first.size,
    )
  )
    return
  const slopes: number[] = []
  for (let i = 0; i < group.length && slopes.length < 4096; i++) {
    const a = group[i]
    if (!a || a.raised || a.rowBase !== undefined) continue
    for (let j = i + 1; j < group.length && j <= i + 6; j++) {
      const b = group[j]
      if (!b || b.start <= a.start) break
      if (b.raised || b.rowBase !== undefined || Math.abs(a.size - b.size) > a.size * 0.3) continue
      const span = (b.start + b.end - a.start - a.end) / 2
      if (span < a.size * 4) continue
      const slope = (b.base - a.base) / span
      if (Math.abs(slope) <= 0.055) slopes.push(slope)
    }
  }
  if (slopes.length < 3) return
  slopes.sort((a, b) => a - b)
  const slope = slopes[slopes.length >> 1] ?? 0
  if (Math.abs(slope) < 0.006) return
  let agree = 0
  for (const s of slopes) if (Math.abs(s - slope) < 0.01) agree++
  if (agree < Math.max(3, slopes.length * 0.65)) return
  for (const w of group) w.rowBase = (w.rowBase ?? w.base) - (slope * (w.start + w.end)) / 2
}
