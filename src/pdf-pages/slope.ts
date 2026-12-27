import type { Letter } from './words.ts'

/**
 * On a page with few words, two level columns can look like sloping rows, because the last line of one
 * column comes just before the first line of the next one. Then the words beside each other in a line
 * are level.
 */
function isLevel(group: readonly Letter[], slope: number) {
  let level = 0
  let all = 0
  for (const [i, a] of group.entries()) {
    const b = group[i + 1]
    if (!b || a.raised || b.raised) continue
    const gap = b.start - a.end
    const rise = Math.abs(slope * (b.start + b.end - a.start - a.end)) / 2
    // A small rise is lost when a scanner program rounds its boxes.
    if (gap < -0.2 * a.size || gap > 2 * a.size || rise < 0.05 * a.size) continue
    all++
    if (Math.abs(b.base - a.base) < 0.2 * rise) level++
  }
  return all > 0 && level > 0.8 * all
}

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
  if (agree < Math.max(3, slopes.length * 0.65) || isLevel(group, slope)) return
  for (const w of group) w.rowBase = (w.rowBase ?? w.base) - (slope * (w.start + w.end)) / 2
}
