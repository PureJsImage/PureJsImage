import { otherCaption } from './captions.ts'
import { sameText } from './letters.ts'
import { around, type Line, type Token, textOf, type Word } from './lines.ts'
import { cellNameOf, nearOf } from './near.ts'
import type { TextPlace, WordChange } from './types.ts'

export function placeOf(tokens: readonly Token[]): TextPlace | undefined {
  const [first] = tokens
  if (!first) return
  const here = tokens.filter((token) => token.page === first.page)
  return {
    page: first.page,
    box: around(here.map(({ box }) => box)),
    text: shorten(textOf(tokens)),
    ...(tokens.some((token) => token.unsure) ? { unsure: true } : {}),
  }
}

const mostText = 4000
const shorten = (text: string) =>
  text.length > mostText ? `${text.slice(0, mostText - 3).trimEnd()}...` : text

const hasDigit = ({ text }: Word) => /\d/u.test(text)
export const joined = (tokens: readonly Word[]) => tokens.map((token) => token.text).join('')

/** Cuts a part of the text into whole lines and the rest before and after them. */
function lineParts(tokens: readonly Token[]) {
  let from = tokens.findIndex((token) => token.at === 0)
  let end = tokens.findLastIndex((token) => token.at === token.line.words.length - 1) + 1
  if (from < 0 || end <= from) [from, end] = [tokens.length, tokens.length]
  return { head: tokens.slice(0, from), lines: tokens.slice(from, end), tail: tokens.slice(end) }
}

/** Two places without the comma or bracket that both values have. */
function bare(old: TextPlace | undefined, next: TextPlace | undefined) {
  if (!old || !next) return []
  const [from, to] = [old.text.match(/[),;:.%]+$/u)?.[0], next.text.match(/[),;:.%]+$/u)?.[0]]
  if (!from || from !== to || from === '%') return [old, next]
  const cut = (place: TextPlace) => ({ ...place, text: place.text.slice(0, -from.length) })
  return [cut(old), cut(next)]
}

const linesIn = (tokens: readonly Token[]) => new Set(tokens.map((token) => token.line)).size

function entry(
  kind: 'new' | 'gone',
  tokens: readonly Token[],
  pages: ReadonlyMap<number, readonly Line[]>,
): WordChange[] {
  const place = placeOf(tokens)
  if (!place) return []
  const lines = linesIn(tokens)
  const [first] = tokens
  const whole = first?.at === 0
  const near = whole ? cellNameOf(tokens, pages) : nearOf(tokens, pages)
  return [
    {
      kind,
      [kind === 'new' ? 'new' : 'old']: place,
      ...(near ? { near } : {}),
      ...(lines > 1 ? { lines } : {}),
    },
  ]
}

export interface Sides {
  readonly old: readonly Token[]
  readonly new: readonly Token[]
}

/** The changes in one place. */
export function changesOf(
  { old, new: next }: Sides,
  oldPages: ReadonlyMap<number, readonly Line[]>,
  newPages: ReadonlyMap<number, readonly Line[]>,
): WordChange[] {
  if (!old.length) return entry('new', next, newPages)
  if (!next.length) return entry('gone', old, oldPages)
  if (sameText(old, next)) return []
  const captions = [old[0]?.line.caption, next[0]?.line.caption]
  if (captions[0] && captions[1] && otherCaption(captions[0], captions[1]))
    return [...entry('gone', old, oldPages), ...entry('new', next, newPages)]
  const [one, two] = [lineParts(old), lineParts(next)]
  // A new row next to a changed value: the row is one change, and the value another one.
  if (!one.lines.length !== !two.lines.length) {
    const lines = one.lines.length
      ? entry('gone', one.lines, oldPages)
      : entry('new', two.lines, newPages)
    const rest = {
      old: one.lines.length ? [...one.head, ...one.tail] : old,
      new: two.lines.length ? [...two.head, ...two.tail] : next,
    }
    return [
      ...(rest.old.length || rest.new.length ? changesOf(rest, oldPages, newPages) : []),
      ...lines,
    ]
  }
  if (old.length === next.length && old.every(hasDigit) && next.every(hasDigit))
    return old.flatMap((token, i): WordChange[] => {
      const other = next[i]
      const [from, to] = other ? bare(placeOf([token]), placeOf([other])) : []
      if (!other || !from || !to || token.text === other.text) return []
      const near = nearOf([other], newPages) ?? nearOf([token], oldPages)
      return [{ kind: 'value', old: from, new: to, ...(near ? { near } : {}) }]
    })
  const [from, to] = [placeOf(old), placeOf(next)]
  const near = nearOf(next, newPages)
  if (!from || !to) return []
  return [{ kind: 'words', old: from, new: to, ...(near && linesIn(next) < 3 ? { near } : {}) }]
}

/** Three or more equal changes are one, except for cells of tables, which have names of their own. */
export function grouped(changes: readonly WordChange[], cells: ReadonlySet<WordChange>) {
  const groups = Map.groupBy(changes, (change) => {
    if (cells.has(change)) return change
    const { kind, old, new: next } = change
    if (kind === 'value' || kind === 'words') return `${old?.text}\n${next?.text}`
    // Such as a word across all pages. It stands on the same place of each of them.
    const place = old ?? next
    return kind !== 'running' && place ? `${kind} ${place.box.map(Math.round)} ${place.text}` : kind
  })
  return [...groups.values()].flatMap((group) => {
    const [first] = group
    if (!first || group.length < 3 || first.kind === 'running') return group
    const { kind } = first
    const everywhere = kind === 'gone' || kind === 'new' ? { kind: 'running' as const } : {}
    return [{ ...first, ...everywhere, times: group.length }]
  })
}
