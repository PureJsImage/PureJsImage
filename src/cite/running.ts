import { middleY, rightOf } from './boxes.ts'
import { type Placed, placed } from './direction.ts'
import type { Paper } from './paper.ts'
import { isCaption } from './title.ts'
import type { Turn } from './turn.ts'

/** Lines at each edge of a page that are compared with other pages. */
const mostLines = 8
/** Pages on each side. Left and right pages can have other headers. */
const nearPages = 2
/** A page number stands in one of this many lines from the edge. */
const numberLines = 6
/** Lines of the page itself in which "continued" is looked for. */
const markLines = 4

/** Words without a wide gap between them. */
interface Piece {
  readonly text: string
  /** The text with a sign in place of each number. */
  readonly key: string
  readonly numbers: readonly number[]
  readonly x: number
  readonly right: number
  /** Index of each word on the page. */
  readonly words: readonly number[]
}

interface EdgeLine {
  readonly y: number
  readonly height: number
  readonly pieces: readonly Piece[]
}

interface Edges {
  readonly top: readonly EdgeLine[]
  /** The last line of the page first. */
  readonly bottom: readonly EdgeLine[]
}

export interface Running {
  /** Index of each word on the page that is no part of its tables. */
  readonly words: ReadonlySet<number>
  /** The lines that come again on other pages. */
  readonly texts: readonly string[]
  /** Directions in which the page says that a table goes on: at its top from the page before. */
  readonly from: ReadonlySet<Turn>
  readonly to: ReadonlySet<Turn>
}

/** A page of which all lines are looked at. */
export const notRunning: Running = {
  words: new Set(),
  texts: [],
  from: new Set(),
  to: new Set(),
}

const digits = /\d+/gu
const textOf = ({ pieces }: EdgeLine) => pieces.map(({ text }) => text).join(' ')

function lineOf(words: readonly (readonly [number, Placed])[]): EdgeLine {
  const sorted = words.toSorted(([, a], [, b]) => a.x - b.x)
  const height = Math.max(...sorted.map(([, word]) => word.height))
  const pieces: { text: string; x: number; right: number; words: number[] }[] = []
  for (const [i, word] of sorted) {
    const last = pieces.at(-1)
    if (last && word.x - last.right < 1.2 * height) {
      last.text += ` ${word.text}`
      last.right = Math.max(last.right, rightOf(word))
      last.words.push(i)
    } else pieces.push({ text: word.text, x: word.x, right: rightOf(word), words: [i] })
  }
  return {
    y: Math.min(...sorted.map(([, word]) => word.y)),
    height,
    pieces: pieces.map((piece) => ({
      ...piece,
      key: piece.text.replace(digits, '#'),
      numbers: (piece.text.match(digits) ?? []).map(Number),
    })),
  }
}

/** The first and the last lines of each direction of a page. */
function edgesOf(words: readonly Placed[]): ReadonlyMap<Turn, Edges> {
  const all = [...words.entries()]
  return new Map(
    [...Map.groupBy(all, ([, { turn }]) => turn)].map(([turn, own]) => {
      const down = own.toSorted(([, a], [, b]) => middleY(a) - middleY(b))
      const linesFrom = (step: 1 | -1) => {
        const lines: (readonly [number, Placed])[][] = []
        for (let i = step > 0 ? 0 : down.length - 1; i >= 0 && i < down.length; i += step) {
          const one = down[i]
          const [, first] = lines.at(-1)?.[0] ?? []
          if (!one) break
          const off = first ? Math.abs(middleY(one[1]) - middleY(first)) : Infinity
          if (first && off < 0.5 * Math.min(first.height, one[1].height)) lines.at(-1)?.push(one)
          else if (lines.length < mostLines) lines.push([one])
          else break
        }
        return lines.map(lineOf)
      }
      return [turn, { top: linesFrom(1), bottom: linesFrom(-1) }]
    }),
  )
}

const isAt = (a: EdgeLine, b: EdgeLine) =>
  Math.abs(a.y - b.y) <= Math.max(3, 0.3 * a.height) &&
  Math.abs(a.height - b.height) <= 0.3 * a.height

const isAligned = (a: Piece, b: Piece, height: number) =>
  Math.min(
    Math.abs(a.x - b.x),
    Math.abs(a.right - b.right),
    Math.abs(a.x + a.right - b.x - b.right) / 2,
  ) <
  0.4 * height

/** A page number can be longer than the one before, and starts or ends at the same place. */
const isBelow = (a: Piece, b: Piece, height: number) => a.key === b.key && isAligned(a, b, height)

const isSame = (a: EdgeLine, b: EdgeLine) =>
  isAt(a, b) &&
  textOf(a) === textOf(b) &&
  Math.abs((a.pieces[0]?.x ?? 0) - (b.pieces[0]?.x ?? 0)) < 3

const pageWord =
  /(?:^|[^\p{L}])(?:page|pages|pg|p|sheet|seite|blatt|página|pagina|pág|pag|folio|sida|side|strona|str|strana|страница|стр|лист)\.?\s*(?:no\.?\s*|:\s*|-\s*)*#|第\s*#|#\s*(?:页|頁|ページ|쪽)|페이지\s*#/iu
const pageOf = /^\W*#\s*(?:of|von|de|di|sur|van|av|из|\/)\s*#\W*$/iu

/**
 * Whether a line has the number of its page: it grows with the pages from the other line. A number
 * without a word such as "page" can also be a reading, so its line must not be a row of a table.
 */
function isNumbered(line: EdgeLine, other: EdgeLine, step: number, isRow: () => boolean) {
  if (!isAt(line, other)) return false
  return line.pieces.some((piece) => {
    const same = other.pieces.find((one) => isBelow(piece, one, line.height))
    if (!same || piece.numbers.length > 6) return false
    if (!piece.numbers.some((number, i) => number - (same.numbers[i] ?? 0) === step)) return false
    if (pageWord.test(piece.key) || pageOf.test(piece.key)) return true
    // A number alone counts pages when nothing else on the line differs. A row of a table has more.
    const others = line.pieces.filter((one) => one !== piece)
    return (
      /^\W*#\W*$/u.test(piece.key) &&
      others.every(
        ({ text, numbers }) =>
          !numbers.length && other.pieces.some((one) => one !== same && one.text === text),
      ) &&
      !isRow()
    )
  })
}

const pitch = (a: EdgeLine, b: EdgeLine) => Math.abs(middleY(a) - middleY(b))

/**
 * Whether a line belongs to the rows next to it: it is as far from them as they are from each other,
 * its letters are as large, and all of it stands in their columns. More space is around the number of
 * a page. `near` has no line that comes again on other pages, such as the rest of a header.
 */
function isRowOf(line: EdgeLine, near: readonly EdgeLine[]) {
  const { pieces, height } = line
  const [next, after] = near
  if (!next || Math.abs(height - next.height) > 0.15 * height) return false
  // The next line can stand on the other side, with this one between them.
  const usual = after ? Math.max(pitch(next, after) / 2, pitch(line, after) - pitch(line, next)) : 0
  if (pitch(line, next) > (after ? 1.25 * usual : 2.5 * height)) return false
  const isIn = (piece: Piece, one: EdgeLine) =>
    one.pieces.length > 1 && one.pieces.some((cell) => isAligned(cell, piece, height))
  const count = near.length
  return pieces.length > 1
    ? pieces.every((piece) => near.some((one) => isIn(piece, one)))
    : count > 2 && pieces.every((piece) => near.every((one) => isIn(piece, one)))
}

/** Headings that are printed again, and rows, stand in the columns of the lines next to them. */
function isInColumns({ y, pieces, height }: EdgeLine, near: readonly EdgeLine[]) {
  if (pieces.length < 2) return false
  const columns = Math.max(0, ...near.map((line) => line.pieces.length))
  const isFar = Math.abs((near[0]?.y ?? y) - y) > 2.5 * height
  if (isFar && pieces.length < columns) return false
  const cells = near.flatMap((line) => (line.pieces.length > 1 ? line.pieces : []))
  const over = pieces.filter((piece) => cells.some((cell) => isAligned(cell, piece, height)))
  if (over.length > 1 && 2 * over.length >= pieces.length) return true
  // Headings in the middle of columns that start at the left: each one stands over its own column.
  // The first lines can lack a column, and a later one can go over several.
  return (
    !isFar &&
    near.some((_, i) => {
      const spans = spansOf(near.slice(0, i + 1))
      const own = pieces.map((piece) =>
        spans.filter(({ x, right }) => x < piece.right && piece.x < right),
      )
      return (
        own.every(({ length }) => length < 2) &&
        new Set(own.flat()).size === own.flat().length &&
        own.flat().length >= Math.max(2, 0.8 * pieces.length, 0.8 * spans.length)
      )
    })
  )
}

/** The columns of some lines, without the lines of one piece. */
function spansOf(lines: readonly EdgeLine[]) {
  const spans: { x: number; right: number }[] = []
  const cells = lines.flatMap(({ pieces }) => (pieces.length > 1 ? pieces : []))
  for (const { x, right } of cells.toSorted((a, b) => a.x - b.x)) {
    const last = spans.at(-1)
    if (last && x < last.right) last.right = Math.max(last.right, right)
    else spans.push({ x, right })
  }
  return spans
}

/** The lines of one edge that are no part of the page itself. */
function runningIn(
  lines: readonly EdgeLine[],
  others: readonly { readonly step: number; readonly lines: readonly EdgeLine[] }[],
  isTop: boolean,
): readonly EdgeLine[] {
  const isElsewhere = (line: EdgeLine) =>
    others.some((other) => other.lines.some((one) => isSame(line, one)))
  /** The lines next to one, the closest first. */
  const besideOf = (at: number) =>
    lines
      .slice(Math.max(0, at - 4), at + 5)
      .filter((line) => line !== lines[at] && !isElsewhere(line))
      .toSorted((a, b) => pitch(a, lines[at] ?? a) - pitch(b, lines[at] ?? b))
  const numbered = lines.map(
    (line, i) =>
      i < numberLines &&
      others.some((other) =>
        other.lines.some((one) =>
          isNumbered(line, one, other.step, () => isRowOf(line, besideOf(i))),
        ),
      ),
  )
  const last = numbered.lastIndexOf(true)
  const run: number[] = []
  for (const [i, line] of lines.entries()) {
    if (numbered[i]) {
      run.push(i)
      continue
    }
    const count = others.filter((other) => other.lines.some((one) => isSame(line, one))).length
    const isAgain =
      count >= Math.min(nearPages, others.length) && !!count && !isCaption(textOf(line))
    if (isAgain && !isInColumns(line, lines.slice(i + 1, i + 5))) run.push(i)
    // The name of a chapter can stand before the page number, and it differs.
    else if (i > last) break
  }
  // A line that comes again right beside others belongs to them, as in a form.
  while (run.length) {
    const i = run.at(-1) ?? 0
    const [own, next] = [lines[i], lines[i + 1]]
    if (!own || !next || numbered[i]) break
    const gap = isTop ? next.y - own.y - own.height : own.y - next.y - next.height
    if (gap > 0.9 * own.height) break
    run.pop()
  }
  return run.flatMap((i) => lines[i] ?? [])
}

/**
 * Finds the lines that stand at the same place on several pages, such as "Report 12, page 3 of 40".
 * They are no part of a table: no heading, no title and no row.
 */
export class RunningLines {
  readonly #paper: Paper
  readonly #edges = new Map<number, Promise<ReadonlyMap<Turn, Edges>>>()

  constructor(paper: Paper) {
    this.#paper = paper
  }

  #edgesOf(page: number) {
    const known = this.#edges.get(page)
    if (known) return known
    for (const old of this.#edges.keys())
      if (Math.abs(old - page) > 2 * nearPages) this.#edges.delete(old)
    const made = (async () => {
      const { words } = await this.#paper.text(page)
      return edgesOf(placed(words, await this.#paper.grid(page)))
    })()
    this.#edges.set(page, made)
    return made
  }

  /**
   * Whether a table can go on from the page before: a line near the top of this page has two cells
   * in the columns of a line near the bottom of that one. It is quick, and says yes too often. A long
   * cell can go on alone. With `isRow` that does not count, because most texts look like one.
   */
  async mayGoOn(page: number, isRow = false): Promise<boolean> {
    if (page < 2) return false
    const [before, own] = [await this.#edgesOf(page - 1), await this.#edgesOf(page)]
    return [...own].some(([turn, { top }]) => {
      const bottom = before.get(turn)?.bottom ?? []
      return top.some((line) =>
        bottom.some(({ pieces }) => {
          const over = line.pieces.filter((a) => pieces.some((b) => isAligned(a, b, line.height)))
          if (isRow) return pieces.length > 1 && over.length > 1
          return over.length > 1 || (over.length > 0 && over.length === line.pieces.length)
        }),
      )
    })
  }

  async on(page: number): Promise<Running> {
    const own = await this.#edgesOf(page)
    const { width, height } = this.#paper.points(page)
    const others: { readonly step: number; readonly edges: ReadonlyMap<Turn, Edges> }[] = []
    for (let near = page - nearPages; near <= page + nearPages; near++) {
      if (near === page || near < 1 || near > this.#paper.count) continue
      const size = this.#paper.points(near)
      // Another shape of the page has its lines at other places.
      if (Math.abs(size.width - width) < 1 && Math.abs(size.height - height) < 1)
        others.push({ step: page - near, edges: await this.#edgesOf(near) })
    }
    const words = new Set<number>()
    const texts = new Set<string>()
    const says = { top: new Set<Turn>(), bottom: new Set<Turn>() }
    for (const [turn, edges] of own)
      for (const edge of ['top', 'bottom'] as const) {
        const same = others.map(({ step, edges }) => ({
          step,
          lines: edges.get(turn)?.[edge] ?? [],
        }))
        const running = new Set(runningIn(edges[edge], same, edge === 'top'))
        for (const line of running) {
          texts.add(textOf(line))
          for (const { text, words: own } of line.pieces) {
            if (isContinued(text)) says[edge].add(turn)
            for (const i of own) words.add(i)
          }
        }
        const rest = edges[edge].filter((line) => !running.has(line)).slice(0, markLines)
        for (const { text, words: own } of rest.flatMap(({ pieces }) => pieces))
          if (isContinued(text)) {
            says[edge].add(turn)
            for (const i of own) words.add(i)
          }
      }
    return { words, texts: [...texts], from: says.top, to: says.bottom }
  }
}

/** Words that say that a table goes on, and that name nothing. */
const continued =
  /^[-–—.…(*\s]*(?:(?:to be |table |is )?continue[ds]?|cont(?:['’.]?d)?\.?|fortsetzung|wird fortgesetzt|suite|à suivre|continuaci[oó]n|contin[uú]a|continua(?:zione|ção)?|segue|vervolg|forts(?:ættes|ätter|etter)?\.?|続き|続く|接上页|续上表|续表|轉下頁|转下页)(?:\s+(?:on|from|auf|von|sur|de|en|na|da|op|på)?\s*(?:the\s+|la\s+|der\s+)?(?:next|previous|following|nächste[rn]?|vorige[rn]?|page|seite|página|pagina|sheet|suivante|précédente|siguiente|anterior)?\s*(?:page|seite|página|pagina|sheet)?\s*\d*)?[-–—.…)*\s]*$/iu

/** Whether a whole cell only says that a table goes on. */
export const isContinued = (text: string) => text.length < 60 && continued.test(text)

const endOfTitle =
  /[\s\p{P}]*(?:[([]\s*(?:continued|cont(?:['’.]?d)?\.?|fortsetzung|forts\.?|suite|continuaci[oó]n|continua(?:zione|ção)?|segue|vervolg|続き|续)\s*[)\]]|[-–—,:]\s*(?:continued|cont['’.]?d|fortsetzung|suite)\.?)\s*$/iu

/** A title without the words that say that the table began on an earlier page. */
export const titleWithout = (text: string) =>
  text.length < 300 ? text.replace(endOfTitle, '') : text
