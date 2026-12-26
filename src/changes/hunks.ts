import type { Hunk } from './align.ts'
import type { Token } from './lines.ts'

const hasDigit = ({ text }: Token) => /\d/u.test(text)

/**
 * Two passages can meet at words that fit both, such as "A new" in front of a lost sentence. Lets the
 * second one begin where a sentence or a line begins.
 */
export function settle(
  toNew: Int32Array,
  toOld: Int32Array,
  a: readonly Token[],
  b: readonly Token[],
) {
  const begins = (j: number) =>
    (/[.!?:]$/u.test(b[j - 1]?.text ?? '.') ? 2 : 0) + (b[j]?.at === 0 ? 1 : 0)
  const fits = (i: number, j: number) => toNew[i] === -1 && a[i]?.text === b[j]?.text
  for (let j = 1; j < b.length; j++) {
    const [end, start] = [(toOld[j - 1] ?? -1) + 1, toOld[j] ?? -1]
    if (!end || start < 0 || start === end) continue
    let best = j
    for (let k = 1; fits(start - k, j - k) && toOld[j - k] === end - k; k++)
      if (begins(j - k) > begins(best)) best = j - k
    for (let k = 0; fits(end + k, j + k) && toOld[j + k] === start + k; k++)
      if (begins(j + k + 1) > begins(best)) best = j + k + 1
    for (let k = Math.min(j, best); k < Math.max(j, best); k++) {
      const [from, to] = best < j ? [end, start] : [start, end]
      toNew[from + k - j] = -1
      toNew[to + k - j] = k
      toOld[k] = to + k - j
    }
    j = Math.max(j, best)
  }
}

/** Moves a new or lost part so that it starts at the start of a line, where the text allows it. */
export function slid({ old, new: next }: Hunk, a: readonly Token[], b: readonly Token[]): Hunk {
  const [tokens, [from, end]] = old[0] === old[1] ? [b, next] : [a, old]
  if (old[0] !== old[1] && next[0] !== next[1]) return { old, new: next }
  for (let by = 0; by < 12; by++) {
    const first = tokens[from - by]
    if (first?.at === 0)
      return old[0] === old[1]
        ? { old: [old[0] - by, old[1] - by], new: [from - by, end - by] }
        : { old: [from - by, end - by], new: [next[0] - by, next[1] - by] }
    if (tokens[from - by - 1]?.text !== tokens[end - by - 1]?.text) break
  }
  return { old, new: next }
}

/** Leaves out words at the ends that stand on the other side of the change too. */
export function trimmed({ old, new: next }: Hunk, a: readonly Token[], b: readonly Token[]): Hunk {
  const same = (n: number, i: number, j: number) => {
    for (let k = 0; k < n; k++) if (!a[i + k] || a[i + k]?.text !== b[j + k]?.text) return false
    return true
  }
  let [i, end] = old
  let [j, stop] = next
  if (i === end || j === stop) return { old, new: next }
  for (let n = 3; n; n--) {
    if (stop - n > j && same(n, end, stop - n)) stop -= n
    else if (end - n > i && same(n, end - n, stop)) end -= n
    if (stop - n > j && same(n, i - n, j)) j += n
    else if (end - n > i && same(n, i, j - n)) i += n
  }
  return { old: [i, end], new: [j, stop] }
}

/** Joins changes that only a small word separates, so that a new phrase is one change. */
export function merged(hunks: readonly Hunk[], b: readonly Token[]) {
  const out: Hunk[] = []
  for (const hunk of hunks) {
    const last = out.at(-1)
    const [gap, same] = last ? [hunk.new[0] - last.new[1], hunk.old[0] - last.old[1]] : [0, 0]
    const full = (h: Hunk) => h.new[1] > h.new[0] && h.old[1] > h.old[0]
    const between = last ? b.slice(last.new[1], hunk.new[0]) : []
    const prose = (h: Hunk) => b.slice(h.new[0], h.new[1]).some((token) => !hasDigit(token))
    if (
      last &&
      gap === same &&
      gap > 0 &&
      gap < 3 &&
      full(last) &&
      full(hunk) &&
      prose(last) &&
      prose(hunk) &&
      !between.some(hasDigit)
    )
      out[out.length - 1] = {
        old: [last.old[0], hunk.old[1]],
        new: [last.new[0], hunk.new[1]],
      }
    else out.push(hunk)
  }
  return out
}
