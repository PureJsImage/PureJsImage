import type { Area } from '../engine/types.ts'
import type { Placed } from './direction.ts'
import { Grid } from './drawn.ts'
import type { Place, Places } from './find.ts'
import { emptyColumn, isAfterNumber, leftOf, type Match, rightOf, signApart } from './match.ts'
import { besideNumber, continuation, touching } from './number-words.ts'
import type { Colors, Paper, Word } from './paper.ts'
import type { Plane } from './rules.ts'
import type { Look } from './table.ts'
import { type Turn, upright, uprightSize } from './turn.ts'

export const separateSign = 'has a separate sign beside it'
export const possibleMinus = 'has a stroke beside it that can be a minus sign'
export const possiblePlus = 'has a stroke beside it that can be a plus sign'

/** Check a short number on the drawing already used for table lines. */
function markOn(
  plane: Plane,
  word: Word,
  scale: number,
  words: readonly Word[],
  stride = 1,
  turn: Turn = 0,
) {
  const { text } = word
  if (
    !/^[-+−$€£¥]?[.,]?\d[\d.,]*(?:[eE][-+]?\d+)?[%‰°℃℉\p{L}²³/]*$/u.test(text) ||
    text.length > 20 ||
    word.confidence !== undefined
  )
    return
  const size = uprightSize(plane, turn)
  const x = Math.round(word.x * scale)
  const y = Math.round(word.y * scale)
  const w = Math.round(word.width * scale)
  const h = Math.round(word.height * scale)
  if (
    h < 6 ||
    h > 256 ||
    w < 4 ||
    w > 1024 ||
    x < 0 ||
    x + w > size.width ||
    y < 0 ||
    y + h > size.height
  )
    return
  const { data, width, height } = plane
  // Walk the original pixels in reading order. A turned page needs no copy.
  const right = stride * (turn === 90 ? -width : turn === 270 ? width : turn === 180 ? -1 : 1)
  const down = stride * (turn === 90 ? 1 : turn === 270 ? -1 : turn === 180 ? -width : width)
  const origin =
    turn === 90
      ? (height - 1) * width
      : turn === 270
        ? width - 1
        : turn === 180
          ? width * height - 1
          : 0
  const start = origin * stride + x * right + y * down
  // The color that most samples have is the background. A cell can be dark, and a number red.
  const bin = (at: number) =>
    ((data[at] ?? 0) >> 4) | (((data[at + 1] ?? 0) >> 4) << 4) | (((data[at + 2] ?? 0) >> 4) << 8)
  const counts = new Uint32Array(stride === 1 ? 16 : 4096)
  let ground = 0
  for (let j = 0; j < h; j++) {
    let at = start + j * down
    for (let i = 0; i < w; i++, at += right) {
      const color = stride === 1 ? (data[at] ?? 0) >> 4 : bin(at)
      const count = (counts[color] ?? 0) + 1
      counts[color] = count
      if (count > (counts[ground] ?? 0)) ground = color
    }
  }
  const red = (ground & 15) * 17
  const green = ((ground >> 4) & 15) * 17
  const blue = (ground >> 8) * 17
  const contrast = (at: number) => {
    const first = Math.abs((data[at] ?? 0) - red)
    return stride === 1
      ? first
      : Math.max(first, Math.abs((data[at + 1] ?? 0) - green), Math.abs((data[at + 2] ?? 0) - blue))
  }
  let strongest = 0
  for (let j = 0; j < h && strongest < 255; j++)
    for (let i = 0; i < w; i++)
      strongest = Math.max(strongest, contrast(start + j * down + i * right))
  // Type without contrast is for the check of hidden words.
  if (strongest < 48) return
  const ink = (i: number, j: number, least = 0.37) =>
    y + j >= 0 &&
    x + i >= 0 &&
    x + i < size.width &&
    y + j < size.height &&
    contrast(start + j * down + i * right) > least * strongest

  // A white patch can erase just the sign or one digit. Leave room for the
  // narrower sign in a proportional font, and for a minus that is thin and pale.
  const digit = w / text.length
  const signed = /^[-+−]/u.test(text)
  if (digit >= 5) {
    let blank = 0
    for (let i = 0; i < w; i++) {
      let j = 0
      while (j < h && !ink(i, j, 0.1)) j++
      blank = j === h ? blank + 1 : 0
      if (blank > digit * (blank === i + 1 && signed ? 0.55 : 0.95))
        return 'can have a covered sign or digit'
    }
  }
  // A short bar with another number centered just below it can be a fraction.
  for (let j = Math.round(0.76 * h); j <= 1.1 * h; j++) {
    if (ink(-Math.ceil(h / 2), j) || ink(w + Math.ceil(h / 2), j)) continue
    let i = 0
    while (i < w && ink(i, j)) i++
    if (i < w) continue
    if (
      words.some(
        (other) =>
          /^\d+$/u.test(other.text) &&
          other.y > word.y + 0.8 * word.height &&
          other.y < word.y + 1.6 * word.height &&
          Math.abs(other.x + other.width / 2 - word.x - word.width / 2) < 0.35 * word.height,
      )
    )
      return 'can be above a fraction bar'
    break
  }
  // A border can be pale or dashed. Most columns are blank, so a few samples of each are enough.
  // Uneven steps do not stay in the gaps of a dotted line.
  const above = Math.max(-y, -Math.round(0.3 * h))
  const below = Math.min(size.height - y, Math.round(1.3 * h))
  const apart = Math.max(1, h >> 3)
  const samples: number[] = []
  for (let j = above; j < below; j += samples.length % 2 ? apart : Math.max(1, apart - 1))
    samples.push(j * down)
  const most = 0.6 * samples.length
  const pale = 0.06 * strongest
  const isBorder = (i: number) => {
    if (x + i < 0 || x + i >= size.width) return false
    let blank = 0
    for (let k = 0; k < samples.length; k++)
      if (contrast(start + (samples[k] ?? 0) + i * right) <= pale && ++blank > most) return false
    const at = (x + i + 0.5) / scale
    const middle = word.y + word.height / 2
    const over = words.find(
      (other) =>
        other.x < at &&
        other.x + other.width > at &&
        other.y < middle &&
        other.y + other.height > middle,
    )
    if (!over) return true
    // The stem of a letter ends with its word. A border goes on above and below it.
    let outside = 0
    let inked = 0
    for (const sample of samples) {
      const level = (y + sample / down + 0.5) / scale
      if (level > over.y && level < over.y + over.height) continue
      outside++
      if (contrast(start + sample + i * right) > pale) inked++
    }
    return outside > 2 && inked >= 0.5 * outside
  }
  // Stop at the first ink. A line through a cell, a border and a row of
  // leaders all continue beyond the short stroke of a minus.
  if (!/^[$€£¥]?[.,]?\d/u.test(text)) return
  // A currency can stand between a sign and its number, and so can a unit. Look beyond them too.
  const edges: [step: -1 | 1, edge: number, from: Word][] = [
    [-1, 0, word],
    [1, w - 1, word],
  ]
  const [before, after] = [leftOf(words, word), rightOf(words, word)]
  if (before && /^\p{Sc}+$/u.test(before.text)) {
    const to = Math.round((before.x + before.width) * scale) - x
    let i = -1
    while (i > to && !isBorder(i)) i--
    if (i <= to) edges.push([-1, Math.round(before.x * scale) - x, before])
  }
  if (after && isAfterNumber(after.text)) {
    const to = Math.round(after.x * scale) - x
    let i = w
    while (i < to && !isBorder(i)) i++
    if (i >= to) edges.push([1, Math.round((after.x + after.width) * scale) - x - 1, after])
  }
  for (const [step, edge, from] of edges) {
    const room = step < 0 ? x + edge : size.width - x - edge - 1
    const near = Math.min(2 * h, room)
    // The next border shows how far the cell goes. The edge of a digit is none.
    let border = 1 + (h >> 3)
    while (border <= room && !isBorder(edge + step * border)) border++
    if (border <= near) {
      // Beyond the edge of a box behind the digits all columns differ from it. That is no line.
      let k = 1
      while (k <= h >> 1 && isBorder(edge + step * (border + k))) k++
      if (k > h >> 1) border = room + 1
    }
    const reach = border > room ? near : border - 1
    // A typed dash counts like a drawn one when it is the last word before that border. In a range
    // there is another number behind it.
    const isSign = (dash: Word) => {
      if (border > room || !/^[-−–]$/u.test(dash.text)) return false
      const next = step < 0 ? leftOf(words, dash) : rightOf(words, dash)
      const end = (x + edge + step * border) / scale
      return !next || (step < 0 ? next.x + next.width <= end : next.x >= end)
    }
    const threshold = 0.37 * strongest
    for (let j = 0; j < h; j++) {
      // Most of the gap is blank. Check the image bounds once for the row.
      let at = start + (edge + step) * right + j * down
      let gap = 1
      while (gap <= reach && contrast(at) <= threshold) {
        gap++
        at += step * right
      }
      if (gap > reach) continue
      let i = edge + step * gap
      if (i === edge + step && ink(edge, j)) continue
      const first = i
      while (Math.abs(i - first) <= 1.2 * h && ink(i, j)) i += step
      const length = Math.abs(i - first)
      if (length < h * 0.2 || length > h * 1.2) continue
      const left = Math.min(first, i - step)
      const mid = left + (length >> 1)
      // Include the opposite edge of a hollow bullet when measuring its height.
      let top = 0,
        bottom = h - 1
      while (top < j && !ink(mid, top)) top++
      while (bottom > j && !ink(mid, bottom)) bottom--
      const high = bottom - top + 1
      const plus = length < 2 * high
      if (plus) {
        if (high > 1.3 * length || j - top < length / 4 || bottom - j < length / 4) continue
        const arm = Math.round(length / 4)
        if (ink(mid - arm, top + arm) || ink(mid + arm, bottom - arm)) continue
        let k = top
        while (k <= bottom && ink(mid, k)) k++
        if (k <= bottom) continue
      }
      let k = 0
      while (k <= length && !ink(i + step * k, j) && !isBorder(i + step * k)) k++
      // Another dash continues a leader. A vertical border ends the cell.
      if (k <= length && !isBorder(i + step * k)) continue
      const x0 = (x + left) / scale
      const x1 = x0 + length / scale
      const level = (y + j + 0.5) / scale
      if (
        words.some(
          (other) =>
            other !== from &&
            !isSign(other) &&
            other.x < (step < 0 ? from.x : x1) &&
            other.x + other.width > (step < 0 ? x0 : from.x + from.width) &&
            other.y < level &&
            other.y + other.height > level,
        )
      )
        continue
      if (plus) {
        // A far plus leaves the amount as it is.
        if (gap > near) continue
        return possiblePlus
      }
      if (!emptyColumn(words, { ...word, x: x0, width: length / scale, text: '-' }, word))
        return possibleMinus
    }
  }
}

/** Use the same stored words and ink check for a reading and for a text check sheet. */
export function numberMark(words: readonly Word[], index: number, turn: Turn, drawing?: Colors) {
  const word = words[index]
  if (!word) return
  // A stored dash across a rule must not hide a stroke inside the cell.
  const mark = drawing && markOn(drawing.rgb, word, drawing.scale, words, 3, turn)
  if (mark === possibleMinus) return mark
  if (/^[$€£¥]?[.,]?\d/u.test(word.text) && signApart(words, index, index, true))
    return separateSign
  return mark
}

/** Keep the warning with its word, so opening the same place checks the drawing too.
 * Drawing a second page can evict the first. Keep no pixels here. */
const marks = new WeakMap<Word, string>()

/** The drawing check sees the whole row. A ruled cell can exclude a stored sign. */
export function markOf(words: readonly Word[], match: Match) {
  const own = match.words.flatMap((index) => words[index] ?? [])
  const first = /^\p{Sc}+$/u.test(own[0]?.text ?? '') ? own[1] : own[0]
  // A number can have a space in it, and the sign can stand after its last part. When the match
  // begins with a sign, it has its sign already.
  const last = /\d/u.test(first?.text ?? '') && own.findLast((word) => /\d/u.test(word.text))
  const mark = match.mark ?? (first && marks.get(first)) ?? (last ? marks.get(last) : undefined)
  return match.ruled && mark === separateSign ? undefined : mark
}

export function checkDrawing(
  drawing: Colors,
  words: readonly Word[],
  place: Area,
  turn: Turn = 0,
  placed?: readonly Word[],
) {
  const grid = {
    width: drawing.rgb.width / drawing.scale,
    height: drawing.rgb.height / drawing.scale,
  }
  const oriented =
    placed ?? (turn ? words.map((word) => ({ ...word, ...upright(word, grid, turn) })) : words)
  let count = 0
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (
      !word ||
      word.x < place.x - 1 ||
      word.y < place.y - 1 ||
      word.x + word.width > place.x + place.width + 1 ||
      word.y + word.height > place.y + place.height + 1
    )
      continue
    if (++count > 8) break
    const mark = numberMark(oriented, i, turn, drawing)
    if (mark) marks.set(word, mark)
  }
}

/** A vertical rule between two groups of digits makes them two cells. */
function divided({ rgb, scale }: Colors, a: Word, b: Word) {
  const y = Math.round((a.y + a.height * 0.5) * scale)
  const radius = Math.min(200, Math.round(a.height * 0.6 * scale))
  const left = Math.round((a.x + a.width) * scale)
  const end = Math.min(Math.ceil(b.x * scale), left + 200)
  for (let x = left; x < end; x++) {
    let j = -radius
    while (j <= radius && (rgb.data[3 * ((y + j) * rgb.width + x)] ?? 255) < 220) j++
    if (j > radius) return true
  }
  return false
}

/** Check only the places selected for citation, using the cached drawing. */
export async function checkGroups(paper: Paper, found: Places): Promise<Places> {
  const places: Place[] = []
  const longer = new Set(found.longer)
  for (const place of found.places) {
    const { match, page } = place
    if (!/\d/u.test(match.text) || place.context.turn) {
      places.push(place)
      continue
    }
    const { words } = await paper.text(page)
    const from = match.words[0] ?? -1,
      to = match.words.at(-1) ?? -1
    const first = words[from],
      last = words[to],
      before = words[from - 1],
      after = words[to + 1]
    if (!first || !last) {
      places.push(place)
      continue
    }
    const drawing = await paper.colors(page)
    if (
      drawing &&
      match.words.some((index, k) => {
        const a = words[match.words[k - 1] ?? -1],
          b = words[index]
        return (
          a &&
          b &&
          a.line === b.line &&
          /\d$/u.test(a.text) &&
          /^\d/u.test(b.text) &&
          divided(drawing, a, b)
        )
      })
    )
      continue
    const grouped = (a: Word, b: Word) =>
      a.line === b.line &&
      (touching(a, b) ||
        (b.x - a.x - a.width <= 0.65 * a.height &&
          a.text !== '0' &&
          /(?:^|[^\d.,])\d{1,3}$/u.test(a.text) &&
          /^\d{3}(?!\d)/u.test(b.text))) &&
      (!drawing || !divided(drawing, a, b))
    if (before && grouped(before, first)) {
      longer.add(`${before.text} ${first.text}`)
      continue
    }
    if (after && grouped(last, after)) {
      longer.add(`${last.text} ${after.text}`)
      continue
    }
    places.push(place)
  }
  return {
    ...found,
    places,
    longer: [...longer].slice(0, 5),
    count: found.count - (found.places.length - places.length),
  }
}

/** The two vertical rules on either side of the number, in drawing pixels. */
function cellEdges(first: Word, look: Look, scale: number) {
  const middle = (first.y + first.height / 2) * scale
  const center = (first.x + first.width / 2) * scale
  let left = -Infinity,
    right = Infinity
  for (const rule of look.rules.down) {
    if (rule.from > middle || rule.to < middle) continue
    if (rule.at > center) right = Math.min(right, rule.at)
    else left = Math.max(left, rule.at)
  }
  return { left, right, center, middle }
}

/** Resolve the sign again with the cell boundaries, which a text search cannot see. */
export function cellSigns(
  words: readonly Placed[],
  match: Match,
  first: Placed,
  look: Look,
  scale: number,
  { left, right } = cellEdges(first, look, scale),
) {
  if (!/^(?:[$€£¥]?[.,]?\d|\p{Sc}+$)/u.test(first.text)) return match
  const ruled = left !== -Infinity || right !== Infinity
  if (!ruled && match.apart) return match
  const apart = signApart(
    words,
    match.words[0] ?? -1,
    match.words.at(-1) ?? -1,
    true,
    left / scale,
    right / scale,
  )
  // A separate plus can be on another text line even without a drawn cell.
  if (!ruled) return apart ? { ...match, apart } : match
  const { apart: _hint, ...rest } = match
  return { ...rest, ruled, ...(apart ? { apart } : {}) }
}

/** Include the rest of a number before making the box of a named cell. */
export function cellNumber(
  words: readonly Placed[],
  match: Match | undefined,
  look: Look,
  scale: number,
  isUnit: (text: string) => boolean,
) {
  if (!match || !/\d/u.test(match.text)) return match
  const indexes = [...match.words]
  const first = words[indexes[0] ?? -1]
  if (!first || indexes.length > 8) return match
  const edges = cellEdges(first, look, scale)
  const { right: edge, center, middle } = edges
  const from = indexes.at(-1) ?? -1
  let until = continuation(words, match) ?? from
  while (until < from + 5) {
    const last = words[until],
      next = words[until + 1]
    if (
      !last ||
      !next ||
      !besideNumber(last, next) ||
      last.text === '0' ||
      !/(?:^|[^\d.,])\d{1,3}$/u.test(last.text) ||
      !/^\d{3}(?!\d)/u.test(next.text)
    )
      break
    until++
  }
  for (let i = from + 1; i <= until; i++) {
    const word = words[i]
    if (!word || word.x * scale >= edge) break
    indexes.push(i)
  }
  if (indexes.length === 1 && /^[-+−]?[\d.,]+$/u.test(first.text)) {
    const box = Grid.of(look).at(center, middle)
    if (box) {
      const unit = words.findIndex(
        (w) =>
          w.turn === first.turn &&
          w.y > first.y + 0.65 * first.height &&
          w.y < first.y + 1.6 * first.height &&
          Math.abs(w.x - first.x) < 0.4 * first.height &&
          (w.y + w.height / 2) * scale < box.bottom &&
          isUnit(w.text),
      )
      if (unit >= 0) indexes.push(unit)
    }
  }
  if (indexes.length !== match.words.length)
    match = { ...match, text: indexes.map((i) => words[i]?.text).join(' '), words: indexes }
  match = cellSigns(words, match, first, look, scale, edges)
  const mark = first.turn ? markOn(look.plane, first, scale, words) : undefined
  return mark ? { ...match, mark } : match
}
