import { limitExceeded } from '../errors.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import { linesOf, nameIn } from './cells.ts'
import { mostNames, mostQuestion } from './check.ts'
import { type Placed, placed } from './direction.ts'
import { termsOf } from './find.ts'
import { Search as TextSearch } from './match.ts'
import type { Word } from './paper.ts'
import type { PageTable, TableValue } from './table-types.ts'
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
    why(terms: readonly string[]) {
      if (!phrase) return 'common'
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

// Keep PM10 a code for an exact search. PM alone also finds the numbered columns.
function termsIn(text: string) {
  const terms: string[] = termsOf(text)
  if (terms.some((term) => /^pm\d+$/u.test(term))) terms.push('pm')
  return terms
}

type Joins = ReadonlyMap<string, string>
const hyphen = /[-\u00ad\u2010\u2011]$/u

/** A normal space between words must survive even if cite can find the letters across it. */
function split(a: Word, b: Word | undefined) {
  return (
    hyphen.test(a.text) ||
    (!!b &&
      a.line === b.line &&
      b.x > a.x &&
      Math.abs(b.x - a.x - a.width) < a.height * 0.15 &&
      Math.abs(b.y + b.height / 2 - a.y - a.height / 2) > a.height * 0.12)
  )
}

function candidates(words: readonly Word[], wanted: readonly string[]) {
  const possible = new Set<string>()
  for (const [i, word] of words.entries()) {
    if (!split(word, words[i + 1])) continue
    const start = termsOf(word.text).at(-1)
    if (start)
      for (const term of wanted)
        if (term.length > start.length && term.startsWith(start)) possible.add(term)
  }
  return possible
}

/** Check the word positions with the same search as cite. Keep the printed name in the job. */
export function joinedWords(
  words: readonly Word[],
  table: PageTable,
  searches: readonly Search[],
): Joins {
  const possible = candidates(
    words,
    searches.flatMap(({ wanted }) => wanted),
  )
  if (!possible.size) return new Map()
  const { region } = table
  const inside = placed(
    words.filter(
      (w) =>
        middleX(w) >= region.x &&
        middleX(w) <= rightOf(region) &&
        middleY(w) >= region.y &&
        middleY(w) <= bottomOf(region),
    ),
    table.size,
  )
  return joinsIn(inside, possible)
}

function joinsIn(inside: readonly Placed[], possible: ReadonlySet<string>): Joins {
  const joins = new Map<string, string>()
  for (const term of possible) {
    for (const match of new TextSearch(term).in(inside).matches) {
      const parts = match.words.flatMap((i) => inside[i] ?? [])
      if (
        parts.length > 1 &&
        parts.every((part, i) => i === parts.length - 1 || split(part, parts[i + 1]))
      )
        joins.set(match.text, term)
    }
  }
  return joins
}

/** Never discard a page because a word of a heading was printed in parts. */
export function pagesFor(searches: readonly Search[]) {
  const wanted = searches.flatMap((search) => search.wanted)
  return (words: readonly Word[]) => {
    const terms = new Set(termsIn(words.map((word) => word.text).join(' ')).map(full))
    const fits = () => searches.some(({ wanted }) => wanted.every((word) => terms.has(word)))
    if (fits()) return true
    // A prefix alone would open every page with e.g. "M-" for "measurement".
    const possible = candidates(words, wanted)
    if (!possible.size) return false
    const upright = words.map((word) => ({ ...word, turn: 0 as const }))
    for (const term of joinsIn(upright, possible).values()) terms.add(term)
    return fits()
  }
}

/** The first column of names is outside PageTable.columns. Check the heading beside it. */
export function overNames(table: PageTable, words: readonly Word[]) {
  const { region, columns, rows } = table
  const first = rows[0]
  const next = columns[0]
  if (table.kind !== 'table' || !first?.row.length || !next?.length) return
  const top = Math.min(...first.values.map(({ region }) => region.y))
  const above = words.filter(
    (w) =>
      middleX(w) >= region.x &&
      middleX(w) <= rightOf(region) &&
      middleY(w) >= region.y &&
      bottomOf(w) <= top + 1,
  )
  for (const { cells } of linesOf(placed(above, table.size), [])) {
    const [name, heading] = cells
    if (!name || !heading || name.value) continue
    const beside = nameIn(heading)
    if (next.some((part) => part === beside || part.startsWith(`${beside} `))) return nameIn(name)
  }
}

interface Hint extends Count {
  side: 'title' | 'each'
  name: string
  columns: PageTable['columns']
  file: string
  page: number
}

type Search = ReturnType<typeof searchFor>
type Side = 'row' | 'heading'
type Path = readonly string[]
const keyOf = (path: Path) =>
  JSON.stringify(path.map((name) => name.split(/\p{Nd}+(?:[.,]\p{Nd}+)*/gu)))
// Keep conditions like "(peak)", and letters that tell "Model A" and "Model B" apart.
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

/** A column of units or limits can come before the reading. */
const scoreOf = (label: string, numeric: boolean) =>
  unitColumn.test(label) ? 0 : /\blimits?\b/iu.test(label) ? 1 : numeric ? 3 : 2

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
  /** The key of its row or heading in `spellings`. */
  spelling: string
}
interface Group extends Count {
  side: Side
  why: string
  name: string
  numbered: boolean
  /** A name with another number than the one in the question. */
  other?: string
  spellings: Map<string, Count & { name: string }>
  pairs: Map<string, Pair>
  best?: { pair: Pair; score: number } | undefined
  ranges: Map<string, { unit: string; min?: number; max?: number }>
  doubts: number
  /** The readings below each spelling of a heading in the last file. */
  readings: Map<string, { id: number; numbers: number; texts: number }>
  /** The spellings with several readings in a file. A question for one row would hide the others. */
  every: Set<string>
}

const countFile = (count: Count, id: number) => {
  if (count.last === id) return
  count.files++
  count.last = id
}

/** Count a file once, even if a name occurs on many pages. Keep only one cell per crossing. */
export class Groups {
  readonly searches: readonly Search[]
  readonly groups: Map<string, Group | Hint>[]
  readonly matched: number[]
  /** For each search, the files with more values than its questions can give. */
  readonly more: Count[]
  /** For each search, the first value of the last file. */
  readonly #first: { id: number; group: Group; cell: TableValue }[] = []
  omitted = 0
  #left = 50_000
  constructor(phrases: readonly string[]) {
    this.searches = (phrases.length ? phrases : ['']).map(searchFor)
    this.groups = this.searches.map(() => new Map())
    this.matched = this.searches.map(() => 0)
    this.more = this.searches.map(() => ({ files: 0, last: 0 }))
  }
  #reserve() {
    if (--this.#left < 0)
      throw limitExceeded(
        'Too many distinct table names, crossings or units. Ask for a longer phrase or read fewer files.',
      )
  }
  addTable(id: number, file: string, table: PageTable, joins: Joins, each: string | undefined) {
    const { rows, page, title, columns } = table
    const found = new Set<number>()
    const labels: TableValue[] = []
    for (const { values } of rows)
      for (const cell of values) {
        if (!cell.isName) this.#add(id, file, page, cell, 'row', joins, found)
        if (!cell.isName || cell.number !== undefined)
          this.#add(id, file, page, cell, 'heading', joins, found)
        else if (this.searches[0]?.phrase) labels.push(cell)
      }
    // A text label can have a heading too. Prefer a matching column of readings.
    for (const cell of labels) this.#add(id, file, page, cell, 'heading', joins, found)
    // A title or a heading over row names can point to a table, but cannot select its cells.
    if (!each && !title) return
    for (const [i, search] of this.searches.entries()) {
      const groups = this.groups[i]
      if (!search.phrase || found.has(i) || !groups) continue
      const byName = each && search.why(termsIn(each))
      const name = byName ? each : title
      if (!name || (!byName && !search.why(termsIn(name)))) continue
      if (!valid([name]) || !columns.every(valid)) {
        this.omitted++
        continue
      }
      const side = byName ? 'each' : 'title'
      const key = JSON.stringify([side, name, columns])
      let hint = groups.get(key)
      if (!hint) {
        this.#reserve()
        hint = { side, name, columns, file, page, files: 0, last: 0 }
        groups.set(key, hint)
      }
      countFile(hint, id)
      this.matched[i] = id
    }
  }
  #add(
    id: number,
    file: string,
    page: number,
    cell: TableValue,
    side: Side,
    joins: Joins,
    found: Set<number>,
  ) {
    const row = rowName(cell.row)
    const { heading, text, sure } = cell
    const path = side === 'row' ? row : heading
    if (!path.some((part) => /\p{L}/u.test(part))) return
    if (!valid(cell.row) || !valid(cell.heading)) {
      this.omitted++
      return
    }
    const name = path.join(' ')
    const terms = termsIn(name)
    for (const [parts, word] of joins)
      if (path.some((part) => ` ${part} `.includes(` ${parts} `))) terms.push(word)
    for (const [i, search] of this.searches.entries()) {
      if (cell.isName && cell.number === undefined && found.has(i)) continue
      const why = search.why(terms)
      const groups = this.groups[i]
      if (!why || !groups) continue
      found.add(i)
      this.matched[i] = id
      // Preserve the unit of a heading and the size in PM10. Numbered rows still count together.
      const key =
        side +
        (terms.includes('pm')
          ? JSON.stringify(path)
          : keyOf(
              path.map((part) => (side === 'heading' ? part : withoutUnit(part)).toLowerCase()),
            ))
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
          readings: new Map(),
          every: new Set(),
        }
        groups.set(key, group)
      }
      if (!('pairs' in group)) continue
      const spellingKey = keyOf(path)
      let spelling = group.spellings.get(spellingKey)
      if (!spelling) {
        this.#reserve()
        spelling = { name: path.join(' > '), files: 0, last: 0 }
        group.spellings.set(spellingKey, spelling)
      } else if (spelling.name !== path.join(' > ')) {
        group.numbered = true
        group.other ??= path.join(' > ')
      }
      countFile(spelling, id)
      const fresh = group.last !== id
      countFile(group, id)
      if (!sure) group.doubts++
      const across = side === 'row' ? 'heading' : 'row'
      const other = side === 'row' ? heading : row
      const pairKey = spellingKey + keyOf(other) + (cell.isName ? 'name' : '')
      const numeric = cell.number !== undefined
      let pair = group.pairs.get(pairKey)
      if (!pair) {
        this.#reserve()
        pair = {
          files: 0,
          last: 0,
          chosen: 0,
          numeric,
          spelling: spellingKey,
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
      // One crossing per file.
      const score = scoreOf(other.at(-1) ?? '', numeric)
      if (fresh) group.best = undefined
      const more = this.more[i]
      if (!cell.isName && text && score > 1 && more) {
        let count = group.readings.get(spellingKey)
        if (count?.id !== id) count = { id, numbers: 0, texts: 0 }
        count[numeric ? 'numbers' : 'texts']++
        group.readings.set(spellingKey, count)
        // One text beside one number is a remark.
        if (count.numbers > 1 || count.texts > 1) {
          if (side === 'heading') group.every.add(spellingKey)
          else countFile(more, id)
        }
        const first = this.#first[i]
        if (first?.id !== id) this.#first[i] = { id, group, cell }
        else if (first.group !== group && first.cell !== cell) countFile(more, id)
      }
      if (!cell.isName && (!group.best || score > group.best.score)) {
        if (group.best) group.best.pair.chosen--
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
export const rankNames = (a: Group | Hint, b: Group | Hint) =>
  Number('pairs' in b) - Number('pairs' in a) || mostFirst(a, b) || a.name.length - b.name.length

interface Asked {
  row?: string | Path
  /** The question is about every row below the heading. */
  each?: string
  heading?: string | Path
}
function askOf({ every }: Group, { spelling, example: { row, heading } }: Pair): Asked {
  return {
    ...(every.has(spelling) ? { each: 'row' } : row.length ? { row: question(row) } : {}),
    ...(heading.length ? { heading: question(heading) } : {}),
  }
}

type Match = Omit<ReturnType<typeof cellSummary>, 'by'> & {
  by: Side | Hint['side']
  each?: string
  title?: string
  columns?: PageTable['columns']
}

export function summary(group: Group | Hint, limit: number): Match {
  if ('pairs' in group) return cellSummary(group, limit)
  const { name, side, files, file, page, columns } = group
  return {
    files,
    by: side,
    columns,
    ...(side === 'title'
      ? { title: name, why: 'The table title matches.' }
      : { each: name, why: 'The heading is over the row names.' }),
    example: { file, page, text: name, sure: false },
  }
}

function cellSummary(group: Group, limit: number) {
  const { side, files, why, pairs, ranges, doubts } = group
  const [first, ...others] = [...pairs.values()].sort(
    (a, b) => b.chosen - a.chosen || mostFirst(a, b),
  )
  if (!first) throw new Error('Missing table cell.')
  const { row, heading, ...example } = first.example
  const ask = askOf(group, first)
  const spellings = [...group.spellings.values()]
    .sort(mostFirst)
    .slice(0, limit)
    .map(({ name, files }) => ({ name, files }))
  // Every row of a column has the same question.
  const asked = new Set([JSON.stringify(ask)])
  const chosen = others.filter((pair) => {
    const key = JSON.stringify(askOf(group, pair))
    if (!pair.chosen || asked.has(key)) return false
    asked.add(key)
    return true
  })
  const alternatives = chosen.slice(0, 19).map((pair) => ({
    ...askOf(group, pair),
    file: pair.example.file,
    page: pair.example.page,
  }))
  const also = others.slice(0, limit).map(({ example, files }) => ({
    name: question(side === 'row' ? example.heading : example.row),
    files,
  }))
  return {
    files,
    by: side,
    why,
    ...ask,
    ...(!first.chosen ? { nameOnly: true } : {}),
    ...(alternatives.length ? { alternatives } : {}),
    ...(chosen.length > alternatives.length
      ? { moreAlternatives: chosen.length - alternatives.length }
      : {}),
    ...(group.spellings.size > 1
      ? { spellings, moreSpellings: group.spellings.size - spellings.length }
      : {}),
    ...(group.numbered ? { numbered: true } : {}),
    ...(group.other ? { other: group.other } : {}),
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
    example: { ...example, ...(ask.each && row.length ? { row: question(row) } : {}) },
  }
}
