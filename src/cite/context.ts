import type { Area } from '../engine/types.ts'
import { headLines, withBars } from './bars.ts'
import { shared, spanOf } from './boxes.ts'
import { type Cell, linesOf } from './cells.ts'
import { withCloseCells } from './close-cells.ts'
import type { Placed } from './direction.ts'
import { isQualified, type NumberContext, numberContext } from './number-context.ts'
import { colorsOf, grayOf } from './packed.ts'
import type { Part } from './page.ts'
import type { Grid, Paper } from './paper.ts'
import { cellAt } from './places.ts'
import { hasNames, isFootnoteMark, sentenceAt } from './prose.ts'
import { rulesOf } from './rules.ts'
import { noOthers, noteOf } from './support.ts'
import { type Look, type OtherName, type TableParts, tableAt } from './table.ts'
import { captionsOf } from './title.ts'
import { type Turn, turnedBack, turnPixels, upright, uprightSize } from './turn.ts'
import { pageColumns, spaceOf } from './zone.ts'

/** Words around the place that are looked at. More of them are not one table. */
const mostWords = 6000
/** The smallest step in brightness that is a line, in a drawing and in a scan with its noise. */
const drawnStep = 5
const scannedStep = 24

export interface Context {
  /** The parts on the grid of the page, the place first. */
  readonly parts: readonly Part[]
  readonly turn: Turn
  readonly notes: readonly string[]
  /** The words of each part that can say which place is meant. */
  readonly label: string
  /** The other words of the row, or the words of the sentence. */
  readonly row: string
  /** The same without the names of the row. */
  readonly beside: string
  /** Words in the same line that can belong to other values of it. */
  readonly rest: string
  readonly headings: readonly string[]
  /** The headings over other cells of the row that are wanted. */
  readonly above: (isWanted: (text: string) => boolean) => readonly string[]
  readonly around: string
  /** The names of the row and the column, each on its own. */
  readonly names: readonly string[]
  /** The names of other rows and columns of the table. */
  readonly others: () => readonly OtherName[]
  /** In running text, a few words before and after the place. */
  readonly line: string
  readonly table: boolean
  readonly number?: NumberContext
}

const scaled = (area: Area, by: number): Area => ({
  x: area.x * by,
  y: area.y * by,
  width: area.width * by,
  height: area.height * by,
})

const boxOf = (areas: readonly Area[]): Area => {
  let [x, y, right, bottom] = [Infinity, Infinity, 0, 0]
  for (const area of areas) {
    x = Math.min(x, area.x)
    y = Math.min(y, area.y)
    right = Math.max(right, area.x + area.width)
    bottom = Math.max(bottom, area.y + area.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}

/** An upright page from its words and its drawing, in the same pixels. */
export function lookFrom({
  words,
  rules,
  plane,
  ...page
}: Pick<Look, 'width' | 'height' | 'sideways' | 'plane' | 'rules'> & {
  readonly words: readonly Placed[]
}): Look {
  const heights = words.map(({ height }) => height).sort((a, b) => a - b)
  const letters = heights[heights.length >> 1] ?? 12
  const { lines, bars } = withBars(withCloseCells(linesOf(words, rules.down), letters), {
    rules,
    plane,
    letters,
  })
  const numbered = captionsOf(lines, rules.across, letters, pageColumns({ ...page, lines }))
  const named = new Set(numbered.flatMap((cell) => cell.words))
  const others = headLines(lines, { rules, plane, letters }).filter(
    (cell) => !cell.words.some((word) => named.has(word)),
  )
  const captions = [...numbered, ...others]
  const inCaption = new Set(captions.flatMap((cell) => cell.words))
  // A cell of a table can start with "Table 2" too. Then other cells stand beside it.
  const titles = lines
    .filter(({ cells }) => cells.every((cell) => cell.words.every((word) => inCaption.has(word))))
    .flatMap(({ cells }) => cells.flatMap(({ words: [word] }) => word ?? []))
  return {
    ...page,
    plane,
    rules,
    lines,
    captions,
    bars,
    titles: new Set(titles),
    letters,
    space: spaceOf(lines),
  }
}

/** The drawing of a page and its lines, for all places on it. */
export class Surroundings {
  readonly #paper: Paper
  readonly #page: number
  readonly #grid: Grid
  readonly #words: readonly Placed[]
  readonly #hidden: ReadonlySet<Placed> | undefined
  readonly #looks = new Map<Turn, { look: Look; scale: number }>()

  /** The words in `hidden` are on the page, and no line of a table has them. */
  constructor(
    paper: Paper,
    page: number,
    grid: Grid,
    words: readonly Placed[],
    hidden?: ReadonlySet<Placed>,
  ) {
    this.#paper = paper
    this.#page = page
    this.#grid = grid
    this.#words = words
    this.#hidden = hidden
  }

  /** The upright page around a place. Its words are larger than on the page by `scale`. */
  async look(turn: Turn, place: Area) {
    const known = this.#looks.get(turn)
    if (known) return known
    const plane = await this.#paper.whole(this.#page)
    const scale = plane?.scale ?? 1
    let own = this.#words.filter((word) => word.turn === turn)
    if (own.length > mostWords)
      own = own
        .sort((a, b) => Math.abs(a.y - place.y) - Math.abs(b.y - place.y))
        .slice(0, mostWords)
    const words = own.map((word): Placed => ({ ...word, ...scaled(word, scale) }))
    const hidden = new Set(own.flatMap((word, i) => (this.#hidden?.has(word) ? [i] : [])))
    const size = uprightSize(this.#grid, turn)
    const gray = plane
      ? grayOf(turn ? turnPixels(colorsOf(plane.rgb), turn) : plane.rgb)
      : { width: 1, height: 1, data: new Uint8Array(1) }
    const key = `${this.#page} ${turn}`
    const kept = this.#paper.rules.get(key)
    const rules = kept ?? rulesOf(gray, words, scale < 1 ? scannedStep : drawnStep)
    // On a very dense page the words are others for each place.
    if (words.length < mostWords) this.#paper.rules.set(key, rules)
    // Headings of narrow columns can be turned. Drawn cells show where they belong.
    const sideways = this.#words
      .filter((word) => word.turn !== turn && !this.#hidden?.has(word))
      .map((word): Placed => {
        const area = upright(turnedBack(word, this.#grid, word.turn), this.#grid, turn)
        return { ...word, ...scaled(area, scale) }
      })
    const shown = words.filter((_, i) => !hidden.has(i))
    const page = { width: size.width * scale, height: size.height * scale }
    const look = lookFrom({ ...page, words: shown, sideways, plane: gray, rules })
    const made = { look, scale }
    // A page with more words than that is looked at again for each place.
    if (words.length < mostWords) this.#looks.set(turn, made)
    return made
  }

  /**
   * What belongs to some words: the row and the headings in a table, or the sentence. A search by
   * names knows the table already.
   */
  async of(match: readonly Placed[], known?: TableParts): Promise<Context> {
    const turn = match[0]?.turn ?? 0
    const pieces = byLine(match)
    const { look, scale } = await this.look(turn, pieces[0] ?? boxOf(match))
    const first = scaled(pieces[0] ?? boxOf(match), scale)
    const back = (area: Area) => turnedBack(scaled(area, 1 / scale), this.#grid, turn)
    const part = (role: Part['role'], cell: Area): Part => ({ role, ...back(cell) })
    const places = pieces.map(
      (piece): Part => ({
        role: 'place',
        ...turnedBack(piece, this.#grid, turn),
      }),
    )
    const isOwn = (word: Placed) => match.some((one) => same(one, word, scale))
    const others = ({ words }: Cell) =>
      words
        .filter((word) => !isOwn(word))
        .map(({ text }) => text)
        .join(' ')
    const numeric = match.some((word) => /\d/u.test(word.text))
    const isMark = !known && isFootnoteMark(look, first)
    const table = known ?? (isMark ? undefined : tableAt(look, first))
    if (!table) {
      const sentence = sentenceAt(look, first)
      const cell = numeric && cellAt(look.lines, first)?.text
      const text = sentence?.words ?? []
      const [from, to] = [text.findIndex(isOwn), text.findLastIndex(isOwn)]
      return {
        parts: [...places, ...(sentence ? [part('row', sentence)] : [])],
        turn,
        notes:
          !isMark && hasNames(look, first)
            ? ['Names can stand beside this line, so a name can be missing. Look at the page.']
            : [],
        label: '',
        row: sentence ? others(sentence) : '',
        beside: '',
        rest: '',
        headings: [],
        above: () => [],
        around: '',
        names: [],
        others: noOthers,
        line: text
          .slice(Math.max(0, from - 4), to + 5)
          .map((word) => word.text)
          .join(' '),
        table: false,
        // A comma can separate list items. Words on the same line can qualify a number.
        ...(cell && isQualified(cell) ? { number: { cell, headings: [], titles: [] } } : {}),
      }
    }
    const { row, label, headings, title, context, corner } = table
    const own = (cell: Cell) =>
      cell.words.some((word) => match.some((one) => same(one, word, scale)))
    return {
      parts: [
        ...places,
        ...label.filter((cell) => !own(cell)).map((cell) => part('label', cell)),
        ...(row.length > 1 ? [part('row', boxOf(row))] : []),
        ...headings.map((cell) => part('heading', cell)),
        ...(title ? [part('title', title)] : []),
        ...(context ? [part('context', context)] : []),
      ],
      turn,
      notes: noteOf(table),
      label: label.map(({ text }) => text).join(' '),
      row: [...label, ...row].map(others).join(' '),
      beside: row
        .filter((cell) => !label.includes(cell))
        .map(others)
        .join(' '),
      rest: table.rest.map(others).join(' '),
      headings: headings.map(({ text }) => text),
      above: (isWanted) =>
        [...label, ...row].flatMap((cell) =>
          own(cell) || !isWanted(cell.text)
            ? []
            : [
                ...(tableAt(look, cell)?.headings ?? []),
                ...corner.filter((head) => shared(spanOf(head), spanOf(cell)) > 0),
              ].map(({ text }) => text),
        ),
      around: [...new Set([title, context, ...corner].flatMap((cell) => cell?.text ?? []))].join(
        ' ',
      ),
      names: [...label, ...headings].map(({ text }) => text),
      others: table.others,
      line: '',
      table: true,
      ...(numeric
        ? {
            number: {
              ...numberContext(look, first, table),
              cell: known
                ? undefined
                : (table.row.find(own)?.text ?? cellAt(look.lines, first)?.text),
            },
          }
        : {}),
    }
  }
}

const same = (a: Placed, b: Placed, scale: number) =>
  a.text === b.text && Math.abs(a.x * scale - b.x) < 1 && Math.abs(a.y * scale - b.y) < 1

/** One box for each line of the words. Lines of one narrow cell share a box. */
function byLine(words: readonly Placed[]): readonly Area[] {
  const lines: Placed[][] = []
  for (const word of words) {
    const last = lines.at(-1)
    if (last?.[0]?.line === word.line) last.push(word)
    else lines.push([word])
  }
  const boxes = lines.map(boxOf)
  const [first] = boxes
  const together = boxOf(boxes)
  // The end of a line and the start of the next one lie far apart. A cell is about as wide as its lines.
  const wide = Math.max(...boxes.map(({ width }) => width))
  return first && together.width > 1.5 * wide ? boxes : [together]
}
