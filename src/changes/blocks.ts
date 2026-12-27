import { cellsOutsideTables, overlap, repeatedLines } from './captions.ts'
import { around, type Line, type Phrase, phrases, textOf } from './lines.ts'
import type { Figure } from './paper.ts'
import type { Box } from './places.ts'

const sides = ['below', 'above', 'right', 'left'] as const
type Side = (typeof sides)[number]

/** The first line stands this near below or above a picture. Beside it, columns can be wider. */
const reach = 70
/** Lines of one product follow each other closely, in heights of a line. */
const lineGap = 1.3
/** More lines are the text of a page. */
export const mostLines = 12

/** From the picture to a line on one side of it, or nothing when the line stands elsewhere. */
function gapTo([x, y, w, h]: Box, side: Side, [px, py, pw, ph]: Box) {
  const upright = side === 'below' || side === 'above'
  const facing = upright
    ? overlap(x, w, px, pw) > 0.3 * Math.min(w, pw)
    : overlap(y, h, py, ph) > 0.5 * ph
  const gap = { below: py - y - h, above: y - py - ph, right: px - x - w, left: x - px - pw }[side]
  // A line can reach into the frame of a picture.
  if (!facing || gap < -0.4 * (upright ? ph : pw)) return
  return gap > (upright ? reach : Math.max(reach, w)) ? undefined : Math.max(0, gap)
}

/** The lines on one side of each picture. A line belongs to the nearest picture only. */
function besideAll(figures: readonly Figure[], side: Side, lines: readonly Phrase[]) {
  const first = new Map<Figure, { phrase: Phrase; gap: number }[]>()
  for (const phrase of lines) {
    let best: { figure: Figure; gap: number } | undefined
    for (const figure of figures) {
      const gap = gapTo(figure.box, side, phrase.box)
      if (gap !== undefined && gap < (best?.gap ?? Number.POSITIVE_INFINITY)) best = { figure, gap }
    }
    if (!best) continue
    const own = first.get(best.figure) ?? []
    own.push({ phrase, gap: best.gap })
    first.set(best.figure, own)
  }
  const upright = side === 'below' || side === 'above'
  const blocks = [...first].map(([figure, near]) => {
    const gap = Math.min(...near.map((one) => one.gap))
    const start = near.filter((one) => !upright || one.gap === gap).map((one) => one.phrase)
    return { figure, gap, lines: start }
  })
  grow(blocks, lines, upright ? figures : [])
  return new Map(blocks.map(({ figure, gap, lines }) => [figure, { gap, lines }]))
}

/**
 * Adds the lines that follow above and below, the closest ones first, until a gap ends the block. In a
 * narrow catalog the name of the next product follows closely too, but it stands nearer to its own
 * picture.
 */
function grow(
  blocks: readonly { readonly figure: Figure; readonly lines: Phrase[] }[],
  lines: readonly Phrase[],
  figures: readonly Figure[],
) {
  const taken = new Set(blocks.flatMap((block) => block.lines))
  const left = new Map<Phrase, { gap: number; block: (typeof blocks)[number] }>()
  const reachOut = (block: (typeof blocks)[number]) => {
    if (block.lines.length > mostLines) return
    const [x, y, w, h] = around(block.lines.map(({ box }) => box))
    for (const line of lines) {
      if (taken.has(line)) continue
      const [px, py, pw, ph] = line.box
      const gap = Math.max(py - y - h, y - py - ph)
      if (gap > lineGap * ph || gap >= (left.get(line)?.gap ?? Number.POSITIVE_INFINITY)) continue
      if (overlap(x, w, px, pw) < 0.3 * Math.min(w, pw)) continue
      const side = py > y ? 'above' : 'below'
      const isNearer = (one: Figure) =>
        one !== block.figure && (gapTo(one.box, side, line.box) ?? gap) < gap
      if (!figures.some(isNearer)) left.set(line, { gap, block })
    }
  }
  for (const block of blocks) reachOut(block)
  while (left.size) {
    const [next] = [...left].sort(([, a], [, b]) => a.gap - b.gap)
    if (!next) return
    const [line, { block }] = next
    left.delete(line)
    if (block.lines.length > mostLines) continue
    taken.add(line)
    block.lines.push(line)
    reachOut(block)
  }
}

const inOrder = (lines: readonly Phrase[]) =>
  lines.toSorted((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])

/**
 * Leaves out the lines that come back at the top and at the bottom of most pages. The second part of
 * a broken line, such as `days.`, or `In stock` can stand on one place of all pages too.
 */
function withoutRunning(pages: ReadonlyMap<number, readonly Line[]>) {
  const repeated = repeatedLines(pages)
  const places = Map.groupBy(
    [...pages.values()].flatMap((lines) => phrases(lines)),
    ({ words }) => textOf(words),
  )
  const isRunning = (line: Line, all: readonly Line[]) => {
    if (!repeated.has(line)) return false
    const [x, y, w, h] = line.box
    const same = (places.get(textOf(line.words)) ?? []).filter(
      ({ box }) => Math.abs(box[1] - y) < h,
    )
    if (same.length < 0.8 * (places.get(textOf(line.words))?.length ?? 1)) return false
    return !all.some(({ box: [px, py, pw, ph] }) => {
      const gap = Math.max(py - y - h, y - py - ph)
      return (
        gap > -0.5 * h && gap < 0.5 * h && Math.abs(ph - h) < 0.1 * h && overlap(x, w, px, pw) > 0
      )
    })
  }
  return new Map(
    [...pages].map(([page, lines]) => {
      const all = lines.toSorted((a, b) => a.box[1] - b.box[1])
      const first = all.findIndex((line) => !isRunning(line, all))
      const last = all.findLastIndex((line) => !isRunning(line, all))
      return [page, first < 0 ? [] : all.slice(first, last + 1)] as const
    }),
  )
}

/**
 * The lines around each picture, from top to bottom. One catalog has them below its pictures and
 * another one on the right, so the side counts that fits most pictures. A name can stand above and
 * the price below, so a second side counts too when most pictures have free lines there.
 */
export function blocksOf(figures: readonly Figure[], pages: ReadonlyMap<number, readonly Line[]>) {
  const text = withoutRunning(pages)
  const onPages = [...Map.groupBy(figures, ({ page }) => page)].map(([page, own]) => ({
    own,
    lines: cellsOutsideTables(text.get(page) ?? [], own, mostLines),
  }))
  const blocks = new Map<Figure, Phrase[]>()
  const taken = new Set<Phrase>()
  const left = new Set<Side>(sides)
  while (left.size) {
    const tried = [...left].map((side) => {
      const found = onPages.flatMap(({ own, lines }) => [
        ...besideAll(
          own,
          side,
          lines.filter((line) => !taken.has(line)),
        ),
      ])
      const score = found.reduce((sum, [, { gap }]) => sum + 1 - (0.3 * gap) / (gap + reach), 0)
      return { side, found, score }
    })
    const [best] = tried.sort((a, b) => b.score - a.score)
    if (!best || best.found.length < 0.4 * figures.length) break
    left.delete(best.side)
    for (const [figure, { lines }] of best.found) {
      const free = lines.filter((line) => !taken.has(line))
      for (const line of free) taken.add(line)
      blocks.set(figure, inOrder([...(blocks.get(figure) ?? []), ...free]))
    }
  }
  return blocks
}
