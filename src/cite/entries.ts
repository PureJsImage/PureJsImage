import type { Area } from '../engine/types.ts'
import { bottomOf, median, middleX, rightOf } from './boxes.ts'
import { type Cell, cellOf, sameLine } from './cells.ts'
import { holds } from './columns.ts'
import { goesOn } from './headings.ts'
import { moreName } from './support.ts'
import type { Look, TableParts } from './table.ts'

type Word = Cell['words'][number]

/** Part of a line: a name, its number in front such as "3.2", and the pages behind or before it. */
interface Entry extends Area {
  readonly number: Cell | undefined
  readonly name: Cell | undefined
  readonly pages: readonly Word[]
  /** Set when the page stands before the name. */
  readonly isFirst: boolean
}

/** Lines on each side of an entry that show what kind of list it is in. */
const around = 14
const fewest = 5
const isPage = (text: string) => /^\d{1,4}(?:[-–]\d{1,4})?,?$/u.test(text)
const isNumber = ({ text }: Cell) => /^(?:\d+(?:\.\d+)+\.?|\d+\.|[A-Z]\.(?:\d+\.?)*)$/u.test(text)
const hasLetters = (text: string) => /\p{L}/u.test(text)
const pageOf = ({ pages }: Entry) => Number.parseInt(pages[0]?.text ?? '', 10)

/** The words of a cell before the pages at its end, and these pages. */
function parted(cell: Cell): { readonly name: readonly Word[]; readonly pages: readonly Word[] } {
  const textAt = (i: number) => cell.words[i]?.text ?? ''
  let at = cell.words.length
  for (let i = at - 1; i >= 0 && (isPage(textAt(i)) || textAt(i) === ','); i--) {
    // "Phase 2" is a name, and "2, 66, 69" are three pages.
    if (i + 1 < cell.words.length && !textAt(i).endsWith(',') && textAt(i + 1) !== ',') break
    if (textAt(i) !== ',') at = i
  }
  return { name: cell.words.slice(0, at), pages: cell.words.slice(at) }
}

/** The entries in a line. `leads` says that the pages of this list stand before the names. */
function entriesOf(cells: readonly Cell[], letters: number, leads: boolean): readonly Entry[] {
  const found: Entry[] = []
  const add = (
    number: Cell | undefined,
    name: Cell | undefined,
    pages: readonly Word[],
    isFirst: boolean,
  ) => {
    const words = [...(number?.words ?? []), ...(name?.words ?? []), ...pages]
    const { x, y, width, height } = cellOf(words)
    found.push({ x, y, width, height, number, name, pages, isFirst })
  }
  let number: Cell | undefined
  let first: Cell | undefined
  for (const [i, cell] of cells.entries()) {
    const next = cells[i + 1]
    const last = found.at(-1)
    const gap = next ? next.x - rightOf(cell) : Infinity
    if (isNumber(cell) && next && hasLetters(next.text) && gap < 3 * letters) {
      number = cell
      continue
    }
    const { name, pages } = parted(cell)
    if (!name.length) {
      const isLead = leads && !!next && hasLetters(next.text) && gap < 5 * letters
      if (isLead && pages.length === 1) first = cell
      else if (last?.name && !last.isFirst) {
        found.pop()
        add(last.number, last.name, [...last.pages, ...pages], false)
      } else add(undefined, undefined, pages, false)
      continue
    }
    if (first) add(number, cell, first.words, true)
    else add(number, cellOf(name), pages, false)
    number = undefined
    first = undefined
  }
  return found
}

/**
 * The entry of a list of contents or of an index around the number of its page. In a list of contents
 * the pages grow from entry to entry. In an index they stand right behind the names, at any place.
 */
export function entryOf(look: Look, place: Area): TableParts | undefined {
  const { letters } = look
  const at = look.lines.findIndex(({ cells }) => cells.some((cell) => holds(cell, place)))
  if (at < 0 || look.lines[at]?.cells.some(({ led }) => led)) return
  const isOwn = ({ pages }: Entry) =>
    pages.some(
      (word) => sameLine(word, place) && Math.abs(middleX(word) - middleX(place)) < letters,
    )
  const block = look.lines.slice(Math.max(0, at - 3 * around), at + 3 * around)
  const isPages = (cell: Cell | undefined) => !!cell && !parted(cell).name.length
  const firsts = block.filter(({ cells }) => cells.length > 1 && isPages(cells[0]))
  const lasts = block.filter(
    ({ cells: [...cells] }) => parted(cells.pop() ?? cellOf([])).pages.length,
  )
  const lines = block.map(({ cells }) => entriesOf(cells, letters, firsts.length > lasts.length))
  const own = lines.flat().find(isOwn)
  if (!own) return
  const left = Math.min(own.x, own.name?.x ?? own.x)
  const column = lines
    .flat()
    .filter(({ x }) => x > left - 5 * letters && x < left + 5 * letters)
    .sort((a, b) => a.y - b.y)
  const index = column.indexOf(own)
  const near = column.slice(Math.max(0, index - around), index + around + 1)
  const full = near.filter(
    ({ name, pages, isFirst }) => name && pages.length && isFirst === own.isFirst,
  )
  if (full.length < fewest || full.length < 0.4 * near.length) return
  const isContents = grows(full)
  if (!isContents && (own.isFirst || !isIndex(full, letters))) return
  const {
    lines: name,
    parent,
    unsure,
  } = isContents ? named(column, index, letters) : indexed(column, index, letters)
  const label = [...(parent ? [parent] : []), ...(own.number ? [own.number] : [])]
  const words = name.flatMap((cell) => cell.words)
  if (words.length) label.push(cellOf(words))
  if (!label.length) return
  // A page before its name has nothing on its left. The title of the part stands over it.
  const part = own.isFirst
    ? column
        .slice(0, index)
        .findLast(({ name, x }) => name && x < own.x + 0.5 * letters && name.x === x)
    : undefined
  return {
    row: [...label, cellOf(own.pages)],
    rest: [],
    label: own.isFirst ? [] : label,
    headings: part?.name && !part.pages.length ? [part.name] : [],
    title: isContents ? undefined : letterOver(look, own),
    context: undefined,
    corner: [],
    others: [],
    doubts: unsure ? [moreName] : [],
    list: true,
  }
}

/** Whether the pages of nearly all entries are as high as the ones before them. */
function grows(entries: readonly Entry[]) {
  const pages = entries.map(pageOf)
  const steps = pages.slice(1).map((page, i) => page - (pages[i] ?? page))
  const up = steps.filter((step) => step >= 0).length
  return up >= steps.length - 1 && up >= 0.85 * steps.length && steps.some((step) => step > 0)
}

/** Whether the pages stand right behind names of all lengths, and not below each other. */
function isIndex(entries: readonly Entry[], letters: number) {
  const starts = entries.map(({ pages }) => pages[0]?.x ?? 0).sort((a, b) => a - b)
  const gaps = entries.map(({ name, pages }) => (pages[0]?.x ?? 0) - (name ? rightOf(name) : 0))
  const middle = starts[starts.length >> 1] ?? 0
  const alike = starts.filter((x) => Math.abs(x - middle) < 0.5 * letters).length
  const usual = median(gaps) ?? 0
  // The number of a note is smaller than the word before it.
  const isSmall = ({ name, pages }: Entry) => (pages[0]?.height ?? 0) < 0.8 * (name?.height ?? 0)
  return (
    entries.filter(isSmall).length < 0.3 * entries.length &&
    usual > 0.1 * letters &&
    alike < 0.5 * starts.length &&
    gaps.filter((gap) => Math.abs(gap - usual) < 0.4 * letters).length > 0.7 * gaps.length
  )
}

/** The lines of a name in a list of contents. Its page can stand in the first or the last of them. */
function named(column: readonly Entry[], index: number, letters: number) {
  const own = column[index]
  const lines = own?.name ? [own.name] : []
  const limit = Math.max(...column.flatMap(({ name }) => (name ? [rightOf(name)] : [])))
  let unsure = false
  /** Whether a name ends where the next word had no room, or its words say that it goes on. */
  const isWrapped = (upper: Cell, lower: Cell) => {
    if (goesOn(upper.text, lower.text)) return true
    const [first] = lower.words
    const isFull = !!first && rightOf(upper) + first.width + 0.3 * letters > limit
    if (!isFull) unsure = true
    return isFull
  }
  const isClose = (upper: Cell, lower: Cell) =>
    lower.y - bottomOf(upper) < 0.7 * letters &&
    Math.abs(upper.height - lower.height) < 0.3 * letters
  for (let i = index - 1; i >= 0 && own && !own.number; i--) {
    const [one, first] = [column[i], lines[0]]
    if (!one?.name || !first || one.pages.length || !isClose(one.name, first)) break
    if (one.x > first.x + 0.5 * letters || !isWrapped(one.name, first)) break
    lines.unshift(one.name)
    if (one.number) return { lines, parent: one.number, unsure }
  }
  for (let i = index + 1; i < column.length; i++) {
    const [one, last] = [column[i], lines.at(-1)]
    if (!one?.name || !last || one.pages.length || one.number || !isClose(last, one.name)) break
    if (Math.abs(one.name.x - (own?.name?.x ?? 0)) > 0.5 * letters) break
    // Without a page of its own the next line can start the next entry, which ends below it.
    const next = column[i + 1]
    const isNext = !!next?.pages.length && !next.isFirst && !next.number && next.x >= one.x - 1
    if (isNext && !goesOn(last.text, one.name.text)) break
    lines.push(one.name)
  }
  return { lines, parent: undefined, unsure }
}

/** The lines of a name in an index, and the name above it that it belongs to. */
function indexed(column: readonly Entry[], index: number, letters: number) {
  const near = 0.3 * letters
  const isAt = (a: number, b: number) => Math.abs(a - b) < near
  /** Entries start at these places. Further lines of a name start at others. */
  const starts = column.flatMap((entry, i) =>
    entry.name && column[i - 1]?.pages.length ? [entry.x] : [],
  )
  const isStart = ({ x }: Entry) => starts.some((start) => isAt(start, x))
  let at = index
  // Pages can stand in a line of their own.
  while (at > 0 && !column[at]?.name) at--
  const lines: Cell[] = []
  for (; at >= 0; at--) {
    const entry = column[at]
    if (!entry?.name) break
    lines.unshift(entry.name)
    const above = column[at - 1]
    // "Two-finger scroll and" has another line, and "Slots" can have names of its own below it.
    const isOpen = !!above?.name && goesOn(above.name.text, 'A') && !above.pages.length
    if (
      (isStart(entry) && !isOpen) ||
      !above?.name ||
      above.pages.length ||
      above.x > entry.x + near
    )
      break
  }
  const first = column[at]
  const parent = first
    ? column
        .slice(0, Math.max(0, at))
        .findLast((entry) => entry.x < first.x - near && isStart(entry) && !!entry.name)
    : undefined
  // The entry above can be at the end of the column before.
  const isInner = !!first && column.some((entry) => entry.x < first.x - near && isStart(entry))
  return { lines, parent: parent?.name, unsure: isInner && !parent }
}

/** The letter that a part of an index has above it. */
function letterOver({ lines, letters }: Look, own: Entry): Cell | undefined {
  return lines
    .flatMap(({ cells }) => cells)
    .findLast(
      (cell) =>
        /^\p{L}$/u.test(cell.text) && cell.y < own.y && Math.abs(cell.x - own.x) < 3 * letters,
    )
}
