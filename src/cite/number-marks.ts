import type { Placed } from './direction.ts'
import { Grid } from './drawn.ts'
import type { Place, Places } from './find.ts'
import type { Match } from './match.ts'
import { besideNumber, continuation, touching } from './number-words.ts'
import type { Paper, WholePage, Word } from './paper.ts'
import type { Look } from './table.ts'

/** A vertical rule between two groups of digits makes them two cells. */
function divided({ rgb, scale }: WholePage, a: Word, b: Word) {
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
    const drawing = await paper.whole(page)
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
  const middle = (first.y + first.height / 2) * scale
  const center = (first.x + first.width / 2) * scale
  let edge = Infinity
  for (const rule of look.rules.down) {
    if (rule.at > center && rule.from <= middle && rule.to >= middle) edge = Math.min(edge, rule.at)
  }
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
  if (indexes.length === match.words.length) return match
  const text = indexes.map((i) => words[i]?.text).join(' ')
  return { ...match, text, words: indexes }
}
