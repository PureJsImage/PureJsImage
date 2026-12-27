/** Pixels in runs of the same color. A page of text takes about a fortieth of its memory. */
export interface Packed {
  readonly width: number
  readonly height: number
  /** A count below 128 stands before that many colors and one more. A larger one repeats a color. */
  readonly runs: Uint8Array
}

const mostRun = 128

/** Nothing when the runs would take more than half of the memory, as in a scan. */
export function packed({
  data,
  width,
  height,
}: {
  data: Uint8Array
  width: number
  height: number
}): Packed | undefined {
  const runs = new Uint8Array(data.length >> 1)
  const end = data.length
  let to = 0
  /** Where the count of the open list of colors stands. */
  let list = -1
  for (let at = 0; at < end; ) {
    const [r, g, b] = [data[at], data[at + 1], data[at + 2]]
    let next = at + 3
    const last = Math.min(end, at + 3 * mostRun)
    while (next < last && data[next] === r && data[next + 1] === g && data[next + 2] === b)
      next += 3
    const count = (next - at) / 3
    if (to + 4 > runs.length) return
    if (count > 1) {
      runs[to++] = 126 + count
      list = -1
    } else if (list < 0 || runs[list] === 127) {
      list = to
      runs[to++] = 0
    } else runs[list] = (runs[list] ?? 0) + 1
    runs[to++] = r ?? 0
    runs[to++] = g ?? 0
    runs[to++] = b ?? 0
    at = next
  }
  return { width, height, runs: runs.slice(0, to) }
}

export function unpacked({ runs, width, height }: Packed) {
  const data = new Uint8Array(3 * width * height)
  for (let from = 0, to = 0; from < runs.length; ) {
    const count = runs[from++] ?? 0
    if (count < 128) {
      const size = 3 * (count + 1)
      data.set(runs.subarray(from, from + size), to)
      from += size
      to += size
      continue
    }
    const [r, g, b] = [runs[from] ?? 0, runs[from + 1] ?? 0, runs[from + 2] ?? 0]
    from += 3
    const end = to + 3 * (count - 126)
    if (r === g && g === b) data.fill(r, to, end)
    else
      for (let at = to; at < end; at += 3) {
        data[at] = r
        data[at + 1] = g
        data[at + 2] = b
      }
    to = end
  }
  return { data, width, height }
}
