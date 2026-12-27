import { limitExceeded } from '../errors.ts'
import { mostNames, mostQuestion } from './check.ts'
import { termsOf } from './find.ts'
import type { Word } from './paper.ts'
import type { TableValue } from './table-types.ts'
import { isUnit, unitColumn } from './units.ts'

const long = new Map([
  ['pwr', 'power'],
  ['wt', 'weight'],
  ['qty', 'quantity'],
  ['avg', 'average'],
  ['min', 'minimum'],
  ['max', 'maximum'],
  ['temp', 'temperature'],
  ['freq', 'frequency'],
  ['dim', 'dimension'],
])

function singular(term: string) {
  if (term.length < 4 || !term.endsWith('s') || /(?:ss|us|is)$/u.test(term)) return term
  if (term.endsWith('ies') && term.length > 4) return `${term.slice(0, -3)}y`
  return term.slice(0, /(?:ches|shes|xes|sses)$/u.test(term) ? -2 : -1)
}

function full(term: string) {
  const one = singular(term)
  return long.get(one) ?? one
}

/** All words must occur. Sharing only "power" does not answer "output power". */
function searchFor(phrase: string) {
  const words = termsOf(phrase)
  const wanted = words.map(full)
  return {
    phrase,
    wanted,
    why(name: string) {
      if (!phrase) return 'common'
      const terms: readonly string[] = termsOf(name)
      if (words.every((word) => terms.includes(word))) return 'same words'
      const found = terms.map(full)
      if (!wanted.every((word) => found.includes(word))) return
      return words
        .filter((word) => !terms.includes(word))
        .map((word) => {
          const other = terms.find((term) => full(term) === full(word)) ?? ''
          return `${other} / ${word}`
        })
        .join(', ')
    },
  }
}

/** A table name consists of stored words, with a space between them. */
export function pagesFor(searches: readonly Search[]) {
  return (words: readonly Word[]) => {
    const terms = new Set(termsOf(words.map((word) => word.text).join(' ')).map(full))
    return searches.some(({ wanted }) => wanted.every((word) => terms.has(word)))
  }
}

type Search = ReturnType<typeof searchFor>
type Side = 'row' | 'heading'
type Path = readonly string[]
const keyOf = (path: Path) =>
  JSON.stringify(path.map((name) => name.split(/\p{Nd}+(?:[.,]\p{Nd}+)*/gu)))
// Keep conditions like "(peak)" and letters that distinguish "Model A" from "Model B".
function withoutUnit(text: string) {
  const match = /[([]\s*([^()[\]\s]+)\s*[)\]]$/u.exec(text)
  const unit = match?.[1]
  if (!match || !unit || unit === 'min' || !isUnit(unit)) return text
  return text.slice(0, match.index).trimEnd() || text
}

function rowName(row: Path) {
  const first = row.findIndex((part) => /\p{L}/u.test(part))
  return first > 0 && row.slice(0, first).every((part) => /^\p{Nd}+[.)]?$/u.test(part))
    ? row.slice(first)
    : row
}

const valid = (path: Path) =>
  path.length <= mostNames && path.every((name) => name.trim() && name.length <= mostQuestion)
const question = (path: Path) => (path.length === 1 ? (path[0] ?? '') : path)

interface Example {
  file: string
  page: number
  text: string
  sure: boolean
  row: Path
  heading: Path
}
interface Count {
  files: number
  last: number
}
interface Pair extends Count {
  example: Example
  chosen: number
  numeric: boolean
}
interface Group extends Count {
  side: Side
  why: string
  name: string
  numbered: boolean
  spellings: Map<string, Count & { name: string }>
  pairs: Map<string, Pair>
  best?: { pair: Pair; score: number }
  ranges: Map<string, { unit: string; min?: number; max?: number }>
  doubts: number
}

const countFile = (count: Count, id: number) => {
  if (count.last === id) return
  count.files++
  count.last = id
}

/** Count a file once, even if a name occurs on many pages. Keep only one cell per crossing. */
export class Groups {
  readonly searches: readonly Search[]
  readonly groups: Map<string, Group>[]
  readonly matched: number[]
  omitted = 0
  #left = 50_000
  constructor(phrases: readonly string[]) {
    this.searches = (phrases.length ? phrases : ['']).map(searchFor)
    this.groups = this.searches.map(() => new Map())
    this.matched = this.searches.map(() => 0)
  }
  #reserve() {
    if (--this.#left < 0)
      throw limitExceeded(
        'Too many distinct table names, crossings or units. Ask for a longer phrase or read fewer files.',
      )
  }
  add(id: number, file: string, page: number, cell: TableValue, side: Side) {
    const row = rowName(cell.row)
    const { heading, text, sure } = cell
    const path = side === 'row' ? row : heading
    if (!path.some((part) => /\p{L}/u.test(part))) return
    if (!valid(cell.row) || !valid(cell.heading)) {
      this.omitted++
      return
    }
    const name = path.join(' ')
    for (const [i, search] of this.searches.entries()) {
      const why = search.why(name)
      const groups = this.groups[i]
      if (!why || !groups) continue
      this.matched[i] = id
      const key = side + keyOf(path.map((part) => withoutUnit(part).toLowerCase()))
      let group = groups.get(key)
      if (!group) {
        this.#reserve()
        group = {
          side,
          why,
          name,
          numbered: false,
          files: 0,
          last: 0,
          pairs: new Map(),
          spellings: new Map(),
          ranges: new Map(),
          doubts: 0,
        }
        groups.set(key, group)
      }
      const spellingKey = keyOf(path)
      let spelling = group.spellings.get(spellingKey)
      if (!spelling) {
        this.#reserve()
        spelling = { name: path.join(' > '), files: 0, last: 0 }
        group.spellings.set(spellingKey, spelling)
      } else if (spelling.name !== path.join(' > ')) group.numbered = true
      countFile(spelling, id)
      const fresh = group.last !== id
      countFile(group, id)
      if (!sure) group.doubts++
      const across = side === 'row' ? 'heading' : 'row'
      const other = side === 'row' ? heading : row
      const pairKey = spellingKey + keyOf(other)
      const numeric = cell.number !== undefined
      let pair = group.pairs.get(pairKey)
      if (!pair) {
        this.#reserve()
        pair = {
          files: 0,
          last: 0,
          chosen: 0,
          numeric,
          example: { file, page, row, heading, text, sure },
        }
        group.pairs.set(pairKey, pair)
      } else {
        if (pair.example[across].some((part, i) => part !== other[i])) group.numbered = true
        if (
          numeric !== pair.numeric
            ? numeric
            : (!pair.example.sure && sure) || (!pair.example.text && text)
        ) {
          pair.example = { file, page, row, heading, text, sure }
          pair.numeric = numeric
        }
      }
      countFile(pair, id)
      // One crossing per file. A column of units or limits can come before the reading.
      const label = other.at(-1) ?? ''
      const score = unitColumn.test(label) ? 0 : /\blimits?\b/iu.test(label) ? 1 : numeric ? 3 : 2
      if (fresh || !group.best || score > group.best.score) {
        if (!fresh && group.best) group.best.pair.chosen--
        group.best = { pair, score }
        pair.chosen++
      }
      const { unit = '', number } = cell
      if (!unit && number === undefined) continue
      let range = group.ranges.get(unit)
      if (!range) {
        this.#reserve()
        range = { unit }
        group.ranges.set(unit, range)
      }
      if (number !== undefined) {
        range.min = Math.min(range.min ?? number, number)
        range.max = Math.max(range.max ?? number, number)
      }
    }
  }
}

const mostFirst = (a: Count, b: Count) => b.files - a.files
/** When the file counts tie, prefer a short label to a sentence that mentions it. */
export const rankNames = (a: Group, b: Group) => mostFirst(a, b) || a.name.length - b.name.length

function askOf({ row, heading }: Example) {
  return {
    ...(row.length ? { row: question(row) } : {}),
    ...(heading.length ? { heading: question(heading) } : {}),
  }
}

export function summary(group: Group, limit: number) {
  const { side, files, why, pairs, ranges, doubts } = group
  const [first, ...others] = [...pairs.values()].sort(
    (a, b) => b.chosen - a.chosen || mostFirst(a, b),
  )
  if (!first) throw new Error('Missing table cell.')
  const { row, heading, ...example } = first.example
  const spellings = [...group.spellings.values()]
    .sort(mostFirst)
    .slice(0, limit)
    .map(({ name, files }) => ({ name, files }))
  const chosen = others.filter((pair) => pair.chosen)
  const alternatives = chosen.slice(0, 19).map(({ example }) => ({
    ...askOf(example),
    file: example.file,
    page: example.page,
  }))
  const also = others.slice(0, limit).map(({ example, files }) => ({
    name: question(side === 'row' ? example.heading : example.row),
    files,
  }))
  return {
    files,
    by: side,
    why,
    ...askOf(first.example),
    ...(alternatives.length ? { alternatives } : {}),
    ...(chosen.length > alternatives.length
      ? { moreAlternatives: chosen.length - alternatives.length }
      : {}),
    ...(group.spellings.size > 1
      ? { spellings, moreSpellings: group.spellings.size - spellings.length }
      : {}),
    ...(group.numbered ? { numbered: true } : {}),
    ...(pairs.size > 1
      ? { pairFiles: first.files, also, morePairs: others.length - also.length }
      : {}),
    ...(ranges.size
      ? {
          ranges: [...ranges.values()].slice(0, limit),
          ...(ranges.size > limit ? { moreUnits: ranges.size - limit } : {}),
        }
      : {}),
    ...(doubts ? { doubts } : {}),
    example,
  }
}
