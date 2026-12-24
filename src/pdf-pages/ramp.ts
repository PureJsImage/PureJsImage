/**
 * Colors along a gradient, for one paint. The range has several small cells for each pixel of the
 * gradient. A cell with one color at both ends has it in between as well. In the other cells, each
 * new color moves the known end of the first or of the last color, so an edge stays exact.
 * `length` is the length of the whole gradient in pixels.
 */
export function ramp(
  color: (t: number) => number,
  low: number,
  high: number,
  pixels: number,
  length: number,
) {
  const need = Math.ceil(4 * length)
  // For a few pixels the table costs more than it saves.
  const cells =
    pixels < 1024 || !(need <= 65536) || high <= low
      ? 0
      : Math.max(need, Math.min(2048, pixels >> 4))
  const ends = new Int32Array(cells + 1).fill(-1)
  const first = new Float64Array(cells).fill(-Infinity),
    last = new Float64Array(cells).fill(Infinity)
  const scale = cells / (high - low)
  let same = NaN,
    kept = 0
  function end(i: number) {
    const known = ends[i] ?? -1
    if (known >= 0) return known
    const found = color(low + i / scale)
    ends[i] = found
    return found
  }
  return (t: number) => {
    if (t === same) return kept
    if (!cells) {
      same = t
      kept = color(t)
      return kept
    }
    const i = Math.max(0, Math.min(cells - 1, Math.floor((t - low) * scale)))
    const a = end(i),
      b = end(i + 1)
    if (a === b || t <= (first[i] ?? 0)) return a
    if (t >= (last[i] ?? 0)) return b
    same = t
    kept = color(t)
    if (kept === a) first[i] = t
    else if (kept === b) last[i] = t
    return kept
  }
}
