/** No partner in the other text. */
const alone = -1

/** Numbers for words, so that a comparison costs little. */
export function numbered(a: readonly string[], b: readonly string[]) {
  const ids = new Map<string, number>()
  const idOf = (word: string) => {
    let id = ids.get(word)
    if (id === undefined) {
      id = ids.size
      ids.set(word, id)
    }
    return id
  }
  return [Int32Array.from(a, idOf), Int32Array.from(b, idOf)] as const
}

/** The places where a run of `size` free words stands only once. */
function runs(ids: Int32Array, partner: Int32Array, size: number) {
  const places = new Map<string, number>()
  let free = 0
  for (let i = 0; i < ids.length; i++) {
    free = partner[i] === alone ? free + 1 : 0
    if (free < size) continue
    const key = ids.subarray(i - size + 1, i + 1).join()
    places.set(key, places.has(key) ? alone : i - size + 1)
  }
  return places
}

/** The longest common subsequence of two short parts, as pairs. */
function common(
  a: Int32Array,
  b: Int32Array,
  [top, bottom]: readonly [number, number],
  [left, right]: readonly [number, number],
) {
  const [high, wide] = [bottom - top, right - left]
  const lengths = new Uint16Array((high + 1) * (wide + 1))
  for (let i = high - 1; i >= 0; i--)
    for (let j = wide - 1; j >= 0; j--) {
      const at = i * (wide + 1) + j
      lengths[at] =
        a[top + i] === b[left + j]
          ? (lengths[at + wide + 2] ?? 0) + 1
          : Math.max(lengths[at + wide + 1] ?? 0, lengths[at + 1] ?? 0)
    }
  const pairs: [number, number][] = []
  for (let i = 0, j = 0; i < high && j < wide; ) {
    const at = i * (wide + 1) + j
    if (a[top + i] === b[left + j] && lengths[at] === (lengths[at + wide + 2] ?? 0) + 1) {
      pairs.push([top + i, left + j])
      i++
      j++
    } else if ((lengths[at + wide + 1] ?? 0) >= (lengths[at + 1] ?? 0)) i++
    else j++
  }
  return pairs
}

const largestTable = 4_000_000

/** Free words between two places, from the first one on or up to the last one. */
function freeAfter(partner: Int32Array, from: number) {
  let end = from
  while (end < partner.length && partner[end] === alone) end++
  return end
}
function freeBefore(partner: Int32Array, end: number) {
  let from = end
  while (from > 0 && partner[from - 1] === alone) from--
  return from
}

/** A part of the new text without a partner, and the part of the old text that stood there. */
export interface Hunk {
  readonly old: readonly [number, number]
  readonly new: readonly [number, number]
}

/**
 * Finds the same words in two texts, also when parts of them stand in another order. The result has
 * the partner of each word of the new text, or -1. Words in `known` belong together from the start.
 */
export function align(
  a: Int32Array,
  b: Int32Array,
  known: readonly (readonly [number, number])[] = [],
) {
  const [toNew, toOld] = [
    new Int32Array(a.length).fill(alone),
    new Int32Array(b.length).fill(alone),
  ]
  const join = (i: number, j: number) => {
    toNew[i] = j
    toOld[j] = i
  }
  for (const [i, j] of known) join(i, j)
  // Long runs first. A run that stands once in each text belongs together wherever it moved.
  for (const size of [12, 6, 4]) {
    const old = runs(a, toNew, size)
    for (const [key, j] of runs(b, toOld, size)) {
      const i = old.get(key)
      if (j === alone || i === undefined || i === alone) continue
      if (toOld[j] !== alone || toNew[i] !== alone) continue
      for (let k = 0; i + k < a.length && j + k < b.length; k++) {
        if (a[i + k] !== b[j + k] || toNew[i + k] !== alone || toOld[j + k] !== alone) break
        join(i + k, j + k)
      }
      for (let k = 1; i >= k && j >= k; k++) {
        if (a[i - k] !== b[j - k] || toNew[i - k] !== alone || toOld[j - k] !== alone) break
        join(i - k, j - k)
      }
    }
  }
  // Then the short parts between them.
  for (let j = 0; j < b.length; ) {
    if (toOld[j] !== alone) {
      j++
      continue
    }
    const end = freeAfter(toOld, j)
    for (const [top, bottom] of around(toNew, toOld, j, end)) {
      if ((bottom - top) * (end - j) > largestTable) continue
      for (const [i, k] of common(a, b, [top, bottom], [j, end])) join(i, k)
      break
    }
    j = Math.max(j + 1, freeAfter(toOld, j))
    while (j < end && toOld[j] !== alone) j++
    j = Math.max(j, end)
  }
  dropScraps(toNew, toOld)
  return { toNew, toOld }
}

const longestScrap = 16
/** Words between two runs of one scrap. */
const nearRuns = 3

/**
 * Two different sentences often share words, such as "must be checked every 3 months, and the". When
 * more other words stand on both sides of a few shared ones, they belong to different sentences.
 */
function dropScraps(toNew: Int32Array, toOld: Int32Array) {
  for (let again = true; again; ) {
    again = false
    for (let j = 0; j < toOld.length; ) {
      const i = toOld[j] ?? alone
      if (i === alone) {
        j++
        continue
      }
      // Follow the text as long as only a few words changed.
      let [end, last, size] = [j + 1, i + 1, 1]
      for (let k = end; k < toOld.length && k - end <= nearRuns; k++) {
        const m = toOld[k] ?? alone
        if (m === alone) continue
        if (m < last || m - last > nearRuns) break
        ;[end, last] = [k + 1, m + 1]
        size++
      }
      const before = Math.max(j - freeBefore(toOld, j), i - freeBefore(toNew, i))
      const after = Math.max(freeAfter(toOld, end) - end, freeAfter(toNew, last) - last)
      if (size <= longestScrap && size < Math.min(before, after)) {
        for (let k = j; k < end; k++) {
          const m = toOld[k] ?? alone
          if (m !== alone) toNew[m] = alone
        }
        toOld.fill(alone, j, end)
        again = true
      }
      j = end
    }
  }
}

/** Free parts of the old text at the place of the free part `from` to `end` of the new one. */
function around(toNew: Int32Array, toOld: Int32Array, from: number, end: number) {
  const parts: [number, number][] = []
  const start = from ? (toOld[from - 1] ?? alone) + 1 : 0
  const first = [start, freeAfter(toNew, start)] as [number, number]
  if (first[1] > first[0]) parts.push(first)
  const stop = end < toOld.length ? (toOld[end] ?? alone) : toNew.length
  const last = [freeBefore(toNew, stop), stop] as [number, number]
  if (last[1] > last[0] && last[0] !== first[0]) parts.push(last)
  return parts
}

/** The parts that have no partner, in the order of the new text, then what is gone. */
export function hunksOf(toNew: Int32Array, toOld: Int32Array): Hunk[] {
  const hunks: Hunk[] = []
  const used = new Uint8Array(toNew.length)
  for (let j = 0; j < toOld.length; ) {
    if (toOld[j] !== alone) {
      j++
      continue
    }
    const end = freeAfter(toOld, j)
    const part = around(toNew, toOld, j, end).find(([from]) => !used[from])
    const at = part?.[0] ?? (j ? (toOld[j - 1] ?? alone) + 1 : 0)
    const old = part ?? ([at, at] as const)
    used.fill(1, old[0], old[1])
    hunks.push({ old, new: [j, end] })
    j = end
  }
  for (let i = 0; i < toNew.length; ) {
    if (toNew[i] !== alone || used[i]) {
      i++
      continue
    }
    const end = freeAfter(toNew, i)
    const at = i ? (toNew[i - 1] ?? alone) + 1 : 0
    hunks.push({ old: [i, end], new: [at, at] })
    i = end
  }
  return hunks
}

/** Parts of the text that stand in another order than before, as [start, end] in the new text. */
export function movedParts(toOld: Int32Array): [number, number][] {
  // Runs that go forward in both texts. Changed words inside of a run do not end it.
  const parts: { from: number; end: number; first: number; last: number; words: number }[] = []
  for (let j = 0; j < toOld.length; j++) {
    const i = toOld[j] ?? alone
    if (i === alone) continue
    const part = parts.at(-1)
    if (part && i > part.last && i - part.last < 40) {
      part.end = j + 1
      part.last = i
      part.words++
    } else parts.push({ from: j, end: j + 1, first: i, last: i, words: 1 })
  }
  // The heaviest chain of parts in the old order stands still. All others moved.
  const best = parts.map((part) => part.words)
  const before = parts.map(() => alone)
  // Only near parts can follow each other when a text has very many of them.
  for (let k = 0; k < parts.length; k++)
    for (let m = Math.max(0, k - 2000); m < k; m++) {
      const [one, two] = [parts[m], parts[k]]
      if (!one || !two || one.last >= two.first) continue
      const sum = (best[m] ?? 0) + two.words
      if (sum > (best[k] ?? 0)) {
        best[k] = sum
        before[k] = m
      }
    }
  const still = new Set<number>()
  let at = best.indexOf(Math.max(...best))
  while (at >= 0) {
    still.add(at)
    at = before[at] ?? alone
  }
  return parts
    .filter((part, k) => !still.has(k) && part.words >= 3)
    .map(({ from, end }) => [from, end])
}
