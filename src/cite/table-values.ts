import type { Area } from '../engine/types.ts'
import { bottomOf } from './boxes.ts'
import type { Joined } from './carried.ts'
import { type Cell, nameIn } from './cells.ts'
import { crossing, strikeNote } from './crossed.ts'
import type { DecimalMark } from './decimal-mark.ts'
import type { Placed } from './direction.ts'
import type { Match } from './match.ts'
import { matchOf } from './named-page.ts'
import { drawnOnly, emptyCell, noValue, saysNothing } from './names-notes.ts'
import { numberContext } from './number-context.ts'
import { cellNumber, checkDrawing } from './number-marks.ts'
import { notToSee, outward } from './page.ts'
import type { Colors, Grid, PageText } from './paper.ts'
import { unionOf } from './paper.ts'
import { wordsIn } from './picture.ts'
import { notesOfDoubt } from './picture-words.ts'
import { cropped, isEmpty } from './pixels.ts'
import { digitsOf, isNoNumber, isUnit, noNumber, printed, withWord } from './printed.ts'
import type { Rules } from './rules.ts'
import { noteOf } from './support.ts'
import type { Look } from './table.ts'
import type { Names, Value } from './table-model.ts'
import type { TableValue } from './table-types.ts'
import { type Turn, turnedBack } from './turn.ts'
import { visibilityNote } from './visibility.ts'

export const unknownLetters =
  'The file does not say what some letters here are. They are \ufffd in the words.'
const forBoth = 'It stands between two columns, so it can belong to one of them or to both.'
const forGroup = 'It stands beside the name of the group, so it can hold for all rows of it.'

/** Heights of a word around a cell in which other words can change it. */
const mostAround = 3
/** Letters of a cell that are kept. */
const mostText = 2000

export const textsIn = (names: Names) => names.map(nameIn)

/** One direction of the words of a page, with what is needed to read a cell of it. */
export interface Side {
  readonly look: Look
  /** The page alone, when headings of an earlier page stand in `look`. */
  readonly page?: Look
  readonly scale: number
  readonly turn: Turn
  readonly grid: Grid
  readonly text: PageText
  /** The words of the page, upright, in the same order. */
  readonly words: readonly Placed[]
  readonly colors: Colors | undefined
  readonly rules: Rules | undefined
  /** Set when the look has headings and names of an earlier page. */
  readonly joined?: Joined
}

/** What the words of a cell say. A cell that stands in several rows is read once. */
interface Written {
  readonly text: string
  readonly region: Area
  readonly number?: number
  readonly unit?: string
  readonly doubts: readonly string[]
  readonly notes: readonly string[]
}

const placeOf = ({ line, x, y, text }: Placed, scale: number) =>
  `${line} ${x * scale} ${y * scale} ${text}`

/** A part of an upright page on the grid of the page. */
export function regionOn(
  { scale, grid, turn }: Pick<Side, 'scale' | 'grid' | 'turn'>,
  { x, y, width, height }: Area,
): Area {
  const area = { x: x / scale, y: y / scale, width: width / scale, height: height / scale }
  return outward(turnedBack(area, grid, turn), grid)
}

/** Reads the cells of one direction of a page. */
export class CellReader {
  readonly #side: Side
  readonly #indexes = new Map<string, number[]>()
  /** The words by their height on the upright page. */
  readonly #bands = new Map<number, number[]>()
  readonly #known = new Map<string, Written>()
  readonly #names = new Map<string, string | undefined>()

  constructor(side: Side) {
    this.#side = side
    for (const [i, word] of side.words.entries()) {
      if (word.turn === side.turn) {
        const key = placeOf(word, side.scale)
        const same = this.#indexes.get(key)
        if (same) same.push(i)
        else this.#indexes.set(key, [i])
      }
      const band = Math.floor(word.y / this.#step())
      const own = this.#bands.get(band)
      if (own) own.push(i)
      else this.#bands.set(band, [i])
    }
  }

  #step() {
    return Math.max(4, (2 * this.#side.look.letters) / this.#side.scale)
  }

  /** The words around some others, in the order of the page. */
  #around(indexes: readonly number[]) {
    const own = indexes.flatMap((i) => this.#side.words[i] ?? [])
    const height = mostAround * Math.max(...own.map((word) => word.height))
    const from = Math.min(...own.map(({ y }) => y)) - height
    const to = Math.max(...own.map(bottomOf)) + height
    const found: number[] = []
    const step = this.#step()
    const [first, last] = [Math.floor((from - height) / step), Math.floor(to / step)]
    for (let band = first; band <= last && band - first < 200; band++)
      for (const i of this.#bands.get(band) ?? []) found.push(i)
    return [...new Set([...found, ...indexes])].sort((a, b) => a - b)
  }

  #matchOf(indexes: readonly number[]): Match | undefined {
    const { words } = this.#side
    if (!indexes.length) return
    const near = this.#around(indexes)
    const at = new Map(near.map((index, i) => [index, i]))
    const found = matchOf(
      near.flatMap((i) => words[i] ?? []),
      indexes.flatMap((i) => at.get(i) ?? []),
    )
    // Only the whole column shows whether a sign in it is an empty cell.
    if (!found || found.apart !== undefined) return matchOf(words, indexes)
    return { ...found, words: found.words.flatMap((i) => near[i] ?? []) }
  }

  /** A line through some words, or something that hides a part of them. */
  #hides(region: Area) {
    const { text, turn, colors, rules } = this.#side
    const inside = wordsIn(text.words, region)
    return crossing(colors, inside, turn, rules) ?? visibilityNote(colors, inside, text.words)
  }

  /** The same for a name. It can stand over or beside many values, and on an earlier page. */
  nameNotes(role: 'row name' | 'heading' | 'title', cells: Names): readonly string[] {
    return cells.flatMap((cell) => {
      const note = this.isOwn(cell) ? this.#hidesName(cell) : this.#earlierNote(cell)
      return note ? [`Check the ${role}. ${note}`] : []
    })
  }

  #hidesName(cell: Cell) {
    const key = `${cell.x} ${cell.y} ${cell.text}`
    if (!this.#names.has(key)) this.#names.set(key, this.#hides(this.regionOf(cell)))
    return this.#names.get(key)
  }

  #earlierNote({ words }: Cell) {
    const { joined } = this.#side
    return words.map((word) => joined?.notes.get(word)).find(Boolean)
  }

  /** What is not certain about some names of this page, for the next page where they are used too. */
  warningsOf(page: number, cells: Names): ReadonlyMap<Placed, string> {
    return new Map(
      cells.filter(this.isOwn).flatMap((cell) => {
        const part = { role: 'heading' as const, ...this.regionOf(cell) }
        const notes = [this.#hidesName(cell) ?? [], notesOfDoubt(this.#side.text, [part])].flat()
        const note = `On page ${page}: ${notes.join(' ')}`
        return notes.length ? cell.words.map((word) => [word, note] as const) : []
      }),
    )
  }

  /** `mark` is the decimal mark of the table. */
  read(
    value: Value,
    title: Cell | undefined,
    mark?: DecimalMark,
  ): TableValue & { readonly column: 0 } {
    const { cell, table, empty, drawn, rows, headings, isName, shared, between } = value
    const written = empty ? this.#empty(cell, drawn) : this.#written(value, title, mark)
    const doubts = [
      ...noteOf(table),
      ...(shared ? [forGroup] : []),
      ...(between ? [forBoth] : []),
      ...this.nameNotes('row name', table.label),
      ...this.nameNotes('heading', table.headings),
      ...written.doubts,
    ]
    return {
      text: written.text,
      row: textsIn(table.label),
      heading: textsIn(table.headings),
      column: 0,
      region: written.region,
      ...(written.number === undefined ? {} : { number: written.number }),
      ...(written.unit === undefined ? {} : { unit: written.unit }),
      sure: !doubts.length,
      notes: [...doubts, ...written.notes],
      ...(rows.length ? { rows: rows.map(textsIn) } : {}),
      ...(headings.length ? { headings: headings.map(textsIn) } : {}),
      ...(isName ? { isName } : {}),
    }
  }

  /** Whether a cell stands on this page. */
  isOwn = (cell: Cell) => {
    const { joined } = this.#side
    return !joined || !cell.words.some((word) => joined.foreign.has(word))
  }

  /** A part of the upright page on the grid of the page. */
  regionOf(area: Area): Area {
    const shift = this.#side.joined?.shift ?? 0
    return regionOn(this.#side, shift ? { ...area, y: area.y - shift } : area)
  }

  #empty(cell: Cell, drawn: boolean): Written {
    const { readBy } = this.#side.text
    return {
      text: '',
      region: this.regionOf(cell),
      doubts: [
        ...(drawn ? [drawnOnly] : []),
        ...(readBy ? [`${readBy} can miss a word, so look at the picture of this cell.`] : []),
      ],
      notes: drawn ? [] : [emptyCell],
    }
  }

  #written({ cell, table }: Value, title: Cell | undefined, mark?: DecimalMark): Written {
    const headings = table.headings.map(({ text }) => text)
    // The unit and the factor of a merged cell can come from each of its headings.
    const key = `${cell.x} ${cell.y} ${cell.text} ${headings.join('|')} ${title?.text}`
    const known = this.#known.get(key)
    if (known) return known
    const { look, scale, turn, grid, text, words, colors, joined, page = look } = this.#side
    const indexes = cell.words
      .flatMap((word) => this.#indexes.get(placeOf(joined?.origins.get(word) ?? word, 1)) ?? [])
      .sort((a, b) => a - b)
    const match = cellNumber(words, this.#matchOf([...new Set(indexes)]), page, scale, isUnit)
    const own = (match?.words ?? indexes).flatMap((i) => words[i] ?? [])
    const around = unionOf(own)
    const region = around ? outward(turnedBack(around, grid, turn), grid) : this.regionOf(cell)
    if (colors) checkDrawing(colors, text.words, region, turn, words)
    const strike = this.#hides(region)
    const number =
      match && !strike
        ? printed(
            match.text,
            match,
            text.words,
            /\d/u.test(match.text) ? numberContext(look, cell, table, title) : undefined,
            mark,
            true,
          )
        : undefined
    const all = match?.text ?? cell.text
    const parts = [
      { role: 'place' as const, ...region },
      ...table.label
        .filter(this.isOwn)
        .map((name) => ({ role: 'label' as const, ...this.regionOf(name) })),
      ...table.headings
        .filter(this.isOwn)
        .map((name) => ({ role: 'heading' as const, ...this.regionOf(name) })),
    ]
    const made: Written = {
      text: all.slice(0, mostText),
      region,
      ...(number && 'value' in number && typeof number.value.value === 'number'
        ? { number: number.value.value, ...(number.value.unit ? { unit: number.value.unit } : {}) }
        : {}),
      doubts: [
        ...(strike ? [strike] : []),
        ...(number && 'why' in number ? [number.why] : []),
        ...(all.includes('\ufffd') ? [unknownLetters] : []),
        ...(colors && isBlank(colors, region) ? [notToSee] : []),
        ...notesOfDoubt(text, parts),
      ],
      notes: [
        ...(saysNothing(all) ? [noValue(all)] : []),
        ...(all.length > mostText ? [`Only the first ${mostText} letters are kept.`] : []),
      ],
    }
    this.#known.set(key, made)
    return made
  }
}

/**
 * Numbers with a unit that is in no list, such as "35 GU". Two cells of the table or more have the
 * same word behind a number, so it is a unit and no name.
 */
export function withOwnUnits(
  values: readonly TableValue[],
  mark?: DecimalMark,
): readonly TableValue[] {
  const wordOf = ({ number, text, notes }: TableValue) =>
    number === undefined && !strikeNote(notes) && !notes.some(isNoNumber)
      ? withWord(text)
      : undefined
  const words = values.map(wordOf)
  const counts = Map.groupBy(
    values.flatMap(({ region }, i) => {
      const unit = words[i]?.[3]
      return unit ? [{ unit, place: `${region.x} ${region.y}` }] : []
    }),
    ({ unit }) => unit,
  )
  return values.map((value, i) => {
    const [, sign, amount = '', unit = ''] = words[i] ?? []
    // A merged cell stands in several rows and is one place.
    const places = new Set(counts.get(unit)?.map(({ place }) => place))
    if (places.size < 2) return value
    const read = digitsOf(amount, mark)
    if ('why' in read)
      return { ...value, sure: false, notes: [...value.notes, noNumber(value.text, read.why)] }
    const number = Number(read.digits)
    return { ...value, number: sign && sign !== '+' ? -number : number, unit }
  })
}

/** Whether all pixels of a part have one color. */
function isBlank({ rgb, scale }: Colors, { x, y, width, height }: Area) {
  const area = { x: x * scale, y: y * scale, width: width * scale, height: height * scale }
  return isEmpty(cropped(rgb, outward(area, rgb)))
}
