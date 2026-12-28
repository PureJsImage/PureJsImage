import { throwIfAborted } from '../abort.ts'
import type { Area } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import type { PdfPages } from '../pdf-pages/index.ts'
import { openedBytes } from '../pdf-pages/opened.ts'
import type { SizeOptions } from '../view/model-sizes.ts'
import { askedOf } from './ask.ts'
import { bottomOf, middleX, shared, spanOf } from './boxes.ts'
import type { Carried, Rest } from './carried.ts'
import type { Cell } from './cells.ts'
import { quoted } from './choose.ts'
import { openPaper } from './cite.ts'
import {
  type DecimalMark,
  type Marks,
  markFor,
  markIn,
  pageMarks,
  together,
} from './decimal-mark.ts'
import { type Asked, closestOf, compared, isFit } from './fits.ts'
import { type Host, openFile } from './host.ts'
import { aloneIn, besideOf, earlierStart } from './name-search.ts'
import { serious } from './named-page.ts'
import { notesOfWords } from './notes.ts'
import { indexFor } from './page-search.ts'
import { Paper, unionOf, type Word } from './paper.ts'
import { drawCited } from './picture.ts'
import { cellsOf } from './places.ts'
import { notRunning, type Running, RunningLines } from './running.ts'
import { firstRow } from './support.ts'
import type { Look } from './table.ts'
import type { Model, Row, Value } from './table-model.ts'
import { continuationNote, type GoesOn, goOn, type More, withOpenTop } from './table-pages.ts'
import {
  carriedInto,
  carriedOf,
  type LastSide,
  lowestOf,
  partsOf,
  readersOf,
  sidesOf,
} from './table-sides.ts'
import type { PageTable, TableRow, TablesAnswer, TablesOptions, TableValue } from './table-types.ts'
import { type CellReader, regionOn, textsIn, unknownLetters, withOwnUnits } from './table-values.ts'
import type { Turn } from './turn.ts'
import type { CitedPicture, CitedRegion, CitedRole, PictureOptions } from './types.ts'
import { unitColumn } from './units.ts'
import { gaps, pagesOf, unreadOf } from './value.ts'

export const noPdf = 'This file is no PDF. Tables are read from the stored words of PDF pages.'

/** Words of one direction that are looked at, those next to its first one. */
const mostWords = 6000
export const usualCells = 20_000
/** Names of rows that a note shows. */
const mostNamed = 5
const fields = [
  'page',
  'row',
  'heading',
  'maxCells',
  'name',
  'limits',
  'signal',
  'words',
  'hiddenWords',
]

/** Wrong options fail before the file is read. */
function questionOf(options: TablesOptions) {
  if (typeof options !== 'object' || options === null || Array.isArray(options))
    throw invalidInput('Pass the options as an object, such as { page: 3 }.')
  checkKeys(options, fields, 'option')
  const { page, row, heading, maxCells = usualCells } = options
  if (page !== undefined && !(Number.isSafeInteger(page) && page > 0))
    throw invalidInput('Set "page" to a number from 1.')
  if (!Number.isSafeInteger(maxCells) || maxCells < 1)
    throw invalidInput('Set "maxCells" to a whole number from 1.')
  const asked = row === undefined && heading === undefined ? undefined : askedOf({ row, heading })
  return { page, asked, maxCells }
}

const isOpen = (input: unknown): input is PdfPages =>
  typeof input === 'object' && input !== null && 'draw' in input && 'pages' in input

/** All tables of a PDF with the names of each cell. The PDF can be open already. */
export async function readTablesWith<Input>(
  input: Input | PdfPages,
  hostOf: (input: Input) => Host,
  options: TablesOptions,
): Promise<TablesAnswer> {
  const question = questionOf(options)
  if (isOpen(input)) {
    const bytes = openedBytes.get(input)
    if (!bytes) throw invalidInput('This PDF is closed. Open it again.')
    if (options.limits || options.words || options.hiddenWords)
      throw invalidInput(
        'This PDF is open already. Pass "limits", "words" and "hiddenWords" to openPdfPages.',
      )
    return tablesOf(Paper.over(bytes, input, options.signal), question, options.signal)
  }
  const { answer, close } = await openTables(hostOf(input), options)
  close()
  return answer
}

/** What a caller can need of a row besides the answer. */
export interface RowParts {
  readonly page: number
  readonly turn: Turn
  /** The parts of the page that show its values, names and headings, and the title. */
  readonly regions: readonly CitedRegion[]
  /** For each heading of `beside`, the values of the whole row that fit it best. Then those of a unit column. */
  readonly beside: readonly (readonly TableValue[])[]
  /** The columns that have a number in some row of the table. */
  readonly numeric: ReadonlySet<number>
}

/** Collects these parts for the rows of an answer. */
export interface Wanted {
  readonly rows: WeakMap<TableRow, RowParts>
  readonly beside: readonly (readonly string[])[]
  /** Only values with the asked heading are of use, so a page that cannot have it is not read. */
  readonly headingOnly?: boolean
  /** A row has one value for the question, so only its closest headings count. */
  readonly closest?: boolean
  readonly last?: LastSide | undefined
}

export interface OpenTables {
  readonly answer: TablesAnswer
  /** A small picture of a row of the answer, with its names and headings. */
  picture(
    row: TableRow,
    options: SizeOptions & Pick<PictureOptions, 'format'>,
  ): Promise<CitedPicture | undefined>
  close(): void
}

/** The same for a caller that needs pictures of the rows too. */
export async function openTables(
  host: Host,
  { fonts, ...options }: TablesOptions & Pick<PictureOptions, 'fonts'>,
): Promise<OpenTables> {
  const question = questionOf(options)
  const file = await openFile(host, options)
  if (!file.pdf) throw invalidInput(noPdf)
  const { paper, identity } = await openPaper(file, { ...options, ...(fonts ? { fonts } : {}) })
  const rows = new WeakMap<TableRow, RowParts>()
  try {
    return {
      answer: await tablesOf(paper, question, options.signal, { rows, beside: [] }),
      async picture(row, size) {
        const found = rows.get(row)
        if (!found) return
        const { page, turn, regions } = found
        const cited = {
          file: identity,
          picture: { page },
          regions,
          ...(turn ? { turn } : {}),
          notes: row.values.flatMap(({ notes }) => notes),
        }
        return (await drawCited(paper, cited, file.platform, size, options.signal)).picture
      },
      close: () => paper.close(),
    }
  } catch (error) {
    paper.close()
    throw error
  }
}

/** A table before the least fitting rows are left out. */
interface Fitted {
  readonly table: PageTable
  /** How well each row fits the question. Without one, all of them fit. */
  readonly levels: readonly number[]
}

export async function tablesOf(
  paper: Paper,
  { page, asked, maxCells }: ReturnType<typeof questionOf>,
  signal: AbortSignal | undefined,
  wanted?: Wanted,
  include?: (words: readonly Word[]) => boolean,
  sample?: readonly number[],
): Promise<TablesAnswer> {
  if (page !== undefined) paper.points(page)
  const pages =
    sample ?? (page === undefined ? Array.from({ length: paper.count }, (_, i) => i + 1) : [page])
  const found: Fitted[] = []
  const [without, notRead, unknown, pictured, dense, noTable]: number[][] = [[], [], [], [], [], []]
  let [whyNotRead, readBy]: (string | undefined)[] = []
  const running = new RunningLines(paper)
  let carried: Carried | undefined
  /** The last row of the page before. */
  let ends: TableRow | undefined
  let left = maxCells
  let stopped: number | undefined
  let last: { readonly page: number; readonly columns: number } | undefined
  const heading = wanted?.headingOnly && page === undefined ? asked?.heading : undefined
  /** The last page with the words of the heading, and the last one that was left out. */
  let [named, passed] = [0, 0]
  for (const number of pages) {
    throwIfAborted(signal)
    const text = await paper.text(number)
    if (text.unread !== undefined) {
      notRead?.push(number)
      whyNotRead ??= text.unread
      continue
    }
    if (text.readBy) {
      pictured?.push(number)
      readBy = text.readBy
    } else if (!text.words.length && !text.blank) without?.push(number)
    if (!text.words.length) continue
    if (text.words.some((word) => word.text.includes('\ufffd'))) unknown?.push(number)
    if (include && !include(text.words)) {
      paper.forget(number)
      continue
    }
    if (heading?.length) {
      const { fit: hasWords } = indexFor(text)
      // A table that goes on can have its heading on any page since the one with its headings.
      const mayGoOn = carried?.page === number - 1 && named >= (carried.head?.page ?? 0)
      if (hasWords(heading)) named = number
      else if (!mayGoOn) {
        passed = number
        paper.forget(number)
        continue
      }
    }
    // A name can stand on an earlier page. Filter rows only after joining the tables.
    if (asked && page !== undefined && page > 1) {
      const start = await earlierStart(paper, page, asked, signal)
      for (let i = start ?? page; i < page; i++) {
        throwIfAborted(signal)
        carried = (await readPage(paper, i, await running.on(i), carried)).carried
        paper.forget(i)
      }
    }
    const known = carried?.page === number - 1 ? carried : undefined
    const lines = await running.on(number)
    if (!known) ends = undefined
    const before =
      known ??
      ((page !== undefined && !asked) || (passed && passed === number - 1)
        ? await carriedInto(paper, running, number)
        : undefined)
    const read = await readPage(paper, number, lines, before, asked, left, wanted)
    carried = read.carried
    if (ends && read.goesOn) {
      const { size: texts } = read.goesOn
      const more: TableRow = { ...ends, goesOnTo: number }
      replaceRow(
        found,
        ends,
        texts ? withNote(more, `Its text can go on on page ${number}.`, read.goesOn) : more,
        wanted,
      )
    }
    if (ends && read.cut)
      replaceRow(
        found,
        ends,
        withNote(
          ends,
          `This row can go on on page ${number}, so its name can lack a part: ${quoted(read.cut)}.`,
        ),
        wanted,
      )
    ends = read.ends
    if (read.dense) dense?.push(number)
    if (!read.any) noTable?.push(number)
    for (const [i, one] of read.tables.entries()) {
      const isFirst = i === 0 && last?.page === number - 1
      const more = isFirst && last && lacksHeadings(one.table) ? goesOn(one.table, last) : []
      found.push({ ...one, table: { ...one.table, notes: [...one.table.notes, ...more] } })
    }
    const lowest = read.tables.findLast(({ table }) => table.kind === 'table')?.table
    last = lowest && { page: number, columns: lowest.columns.length }
    left -= read.cells
    paper.forget(number)
    if (read.stopped) {
      stopped = number
      break
    }
  }
  const { tables, notes } = asked ? closest(found, asked) : { tables: found, notes: [] }
  const pagesWithPicture = include ? [] : await paper.unreadPictures(pages)
  const isScan = !tables.length && !noTable?.length && !!without?.length
  return {
    tables: tables.map(({ table }) => table),
    pagesWithoutTables: noTable ?? [],
    pagesWithoutWords: without ?? [],
    pagesNotRead: unreadOf({ pagesNotRead: notRead ?? [], pagesWithPicture }),
    notes: [
      // A page without words says so itself.
      ...(include || tables.length || isScan || notRead?.length
        ? []
        : [asked ? noneWith(asked) : noneFound]),
      ...(stopped === undefined
        ? []
        : [
            `There are more than ${maxCells} cells, so reading stopped on page ${stopped}. Set "page" or a higher "maxCells".`,
          ]),
      ...(dense?.length
        ? [
            `Only ${mostWords} words of ${pagesOf(dense)} were looked at, so a table can be missing there.`,
          ]
        : []),
      ...notes,
      ...gaps({
        pagesWithoutWords: without ?? [],
        pagesWithUnknown: unknown ?? [],
        pagesNotRead: notRead ?? [],
        pagesWithPicture,
        whyNotRead,
        pagesFromPicture: pictured ?? [],
        readBy,
      }),
    ],
  }
}

/** Put another row in the place of the last one of a page. */
function replaceRow(found: Fitted[], old: TableRow, row: TableRow, wanted: Wanted | undefined) {
  const at = found.findLastIndex(({ table }) => table.rows.at(-1) === old)
  const one = found[at]
  if (!one) return
  found[at] = { ...one, table: { ...one.table, rows: [...one.table.rows.slice(0, -1), row] } }
  const parts = wanted?.rows.get(old)
  if (parts) wanted?.rows.set(row, parts)
}

const noneFound = 'No table was found in the stored words.'
const noneWith = ({ row, heading }: Asked) =>
  `No table has a value with ${[
    ...(row.length ? [`the row ${quoted(row.join(' > '))}`] : []),
    ...(heading.length ? [`the heading ${quoted(heading.join(' > '))}`] : []),
  ].join(' and ')}.`

/** Whether no cell of a table has a heading that is certain. */
const lacksHeadings = ({ kind, rows }: PageTable) =>
  kind === 'table' &&
  rows.every(({ values }) =>
    values.every(
      ({ heading, notes }) => !heading.length || notes.some((note) => note.includes(firstRow)),
    ),
  )

/** A table without headings can be the rest of the one on the page before. */
const goesOn = (
  { columns }: PageTable,
  last: { readonly page: number; readonly columns: number },
) =>
  Math.abs(columns.length - last.columns) <= 1
    ? [
        `Its headings are not certain. It can go on from the table on page ${last.page}, so look for the headings there.`,
      ]
    : []

/** Leave out rows that fit less well when others fit, and say so. */
function closest(found: readonly Fitted[], asked: Asked) {
  const best = Math.max(0, ...found.flatMap(({ levels }) => levels))
  // More words in a name than in the question are usual: "Standby power" has several loads.
  const least = Math.min(best, 2)
  const out: string[] = []
  const tables = found.flatMap((one) => {
    const rows = one.table.rows.filter((row, i) => {
      if ((one.levels[i] ?? 0) >= least) return true
      out.push(row.row.join(' > '))
      return false
    })
    return rows.length ? [{ ...one, table: { ...one.table, rows } }] : []
  })
  const names = [...new Set(out)]
  const shown = names.slice(0, mostNamed).map(quoted).join(', ')
  const said = [asked.row, asked.heading]
    .filter(({ length }) => length)
    .map((all) => quoted(all.join(' > ')))
  return {
    tables,
    notes: out.length
      ? [
          `${out.length === 1 ? 'One more row has' : `${out.length} more rows have`} the words ${said.join(' and ')} only in part or in another form, and ${out.length === 1 ? 'was' : 'were'} left out: ${shown}${names.length > mostNamed ? ' and others' : ''}.`,
        ]
      : [],
  }
}

export async function readPage(
  paper: Paper,
  page: number,
  running: Running,
  before: Carried | undefined,
  asked?: Asked,
  /** Omit to follow the table without reading its values. */
  most?: number,
  wanted?: Wanted,
) {
  let continuation: { more: More; scale: number } | undefined
  const { grid, text, turns, sideOf } = await sidesOf(paper, page, running, wanted?.last)
  const tables: Fitted[] = []
  let [cells, any, stopped] = [0, false, false]
  let carried: Carried | undefined
  /** The last row of the last table. */
  let ends: TableRow | undefined
  /** Set when the first row belongs to the last one of the page before: the columns of its texts. */
  let goesOn: ReadonlySet<number> | undefined
  /** The first name of the page, when it can be a part of the last name of the page before. */
  let cut: string | undefined
  /** Words of the direction that has most of them. */
  let mostOwn = 0
  for (const [turn, own] of turns) {
    const [first] = own
    // A table has at least two names and a value.
    if (!first || own.length < 3) continue
    const read = await sideOf(turn, first)
    const { place, all } = read
    const more = before && goOn(before, place, all)
    const parts = partsOf(read, more)
    const readerFor = await readersOf(paper, read, more)
    const lowest = lowestOf(parts)
    if (lowest && own.length >= mostOwn) {
      mostOwn = own.length
      carried = carriedOf(read, parts, before, readerFor)
    }
    if (more) continuation = { more, scale: read.scale }
    if (most === undefined) continue
    for (const [i, part] of parts.entries()) {
      const { kind, look } = part
      const reader = readerFor(part)
      const model = page > 1 && !i ? withOpenTop(part.model, look) : part.model
      any = true
      const kept: Fitting = asked
        ? fitting(look, model.rows, asked, wanted?.closest)
        : { rows: model.rows, levels: [], from: model.rows }
      if (!kept.rows.length) continue
      const count = kept.rows.flatMap(({ values }) => values).length
      if (cells + count > most) {
        stopped = true
        break
      }
      cells += count
      const region = reader.regionOf(model.area)
      const found = await notesOfWords(paper, page, [{ role: 'place', ...region }])
      const doubts = [
        // Headings of this page stay certain when only the page before is not.
        ...(part.goesOn && !part.goesOn.isSure && part.goesOn.headingsOn !== undefined
          ? [perhaps(part.goesOn)]
          : []),
        ...found.filter((note) => note !== unknownLetters && !isAboutFont(note)),
        ...reader.nameNotes('title', model.title ? [model.title] : []),
      ]
      const mark = markFor(marksOf(model), pageMarks(text.words))
      const made = tableOf(page, grid, region, model, kind, kept.rows, reader, doubts, mark)
      const table = part.goesOn
        ? withPages(made, part.goesOn, model.rows, kept.from, reader.isOwn)
        : made
      const note = before && more && part === more && continuationNote(before, more, text)
      tables.push({
        levels: kept.levels,
        table: note ? { ...table, notes: [...table.notes, note] } : table,
      })
      const { rest } = part.goesOn ?? {}
      if (rest?.isSame) goesOn = textColumns(rest, model.rows[0])
      if (part.goesOn?.tail) cut = part.goesOn.tail.cell.text
      else if (part.goesOn?.cut !== undefined) cut = table.rows[0]?.row.at(-1)
      if (part === lowest && kept.from.at(-1) === model.rows.at(-1)) ends = table.rows.at(-1)
      if (!wanted) continue
      const numeric = new Set(
        model.rows.flatMap(({ values }) =>
          values.flatMap(({ cell, column }) => (cell.value ? column + 1 : [])),
        ),
      )
      for (const [i, row] of table.rows.entries()) {
        const [own, whole] = [kept.rows[i], kept.from[i]]
        if (!own || !whole) continue
        wanted.rows.set(row, {
          page,
          turn,
          regions: regionsOf(own, row, model, reader),
          beside: [
            ...wanted.beside.map((heading) => closestIn(look, whole, heading)),
            whole.values.filter(({ table }) => unitColumn.test(table.headings.at(-1)?.text ?? '')),
          ].map((values) =>
            values.map((value) => ({
              ...reader.read(value, model.title, mark),
              column: value.column + 1,
            })),
          ),
          numeric,
        })
      }
    }
    if (stopped) break
  }
  const dense = [...turns.values()].some(({ length }) => length > mostWords)
  return { tables, cells, any, stopped, dense, carried, ends, goesOn, cut, continuation }
}

const perhaps = ({ page }: GoesOn) =>
  `It is not certain that this table goes on from page ${page}. Its headings or the name of its first rows are taken from there.`

const unsure = (value: TableValue, note: string): TableValue => ({
  ...value,
  sure: false,
  notes: [...value.notes, note],
})

/** The values of a row in some columns, or all of them, with a note. */
const withNote = (row: TableRow, note: string, columns?: ReadonlySet<number>): TableRow => ({
  ...row,
  values: row.values.map((value) =>
    !columns || columns.has(value.column) ? unsure(value, note) : value,
  ),
})

/** A table with the pages of its headings and of its first row. */
function withPages(
  table: PageTable,
  goesOn: GoesOn,
  all: readonly Row[],
  kept: readonly Row[],
  isOwn: (cell: Cell) => boolean,
): PageTable {
  const { page, headingsOn, isSure, rest, cut, tail } = goesOn
  const { rows, ...others } = table
  const texts = textColumns(rest, all[0])
  const first = (row: TableRow): TableRow => {
    if (cut !== undefined)
      return withNote(
        row,
        `This row can be the rest of the row ${quoted(cut)} on page ${page}, so its name can lack a part.`,
      )
    if (!rest) return row
    if (!rest.isSame)
      return withNote(row, `This row has no name. The last name of page ${page} is taken for it.`)
    const more = { ...row, startsOn: page }
    return texts.size ? withNote(more, `Its text can begin on page ${page}.`, texts) : more
  }
  // A name in small letters can be that of a group too.
  const group = tail && !tail.isSure ? tail.cell.text : undefined
  const inGroup = (row: TableRow) =>
    group !== undefined && row.group === group
      ? withNote(
          row,
          `${quoted(group)} can be the rest of the last name on page ${page} and not the name of a group.`,
        )
      : row
  // Below headings of this page, only the names from the other page are not certain.
  const isGuess = ({ names, group }: Row) =>
    !isSure &&
    headingsOn === undefined &&
    [...names, ...(group ? [group] : [])].some((cell) => !isOwn(cell))
  return {
    ...others,
    goesOnFrom: page,
    ...(headingsOn === undefined ? {} : { headingsOn }),
    rows: rows.map((row, i) => {
      const own = kept[i]
      const made = inGroup(own && own === all[0] ? first(row) : row)
      return own && isGuess(own) ? withNote(made, perhaps(goesOn)) : made
    }),
  }
}

/** The first texts of some cells, and how many more there are. */
const someOf = (cells: readonly Cell[]) =>
  [
    ...cells.slice(0, mostNamed).map(({ text }) => quoted(text)),
    ...(cells.length > mostNamed ? [`and ${cells.length - mostNamed} more`] : []),
  ].join(', ')

/** The columns in which a row can go on with a text of the page before. */
const textColumns = (rest: Rest | undefined, row: Row | undefined): ReadonlySet<number> =>
  new Set(
    row?.values.flatMap(({ cell, column }) =>
      rest?.isSame && rest.texts.some((text) => middleX(text) === middleX(cell))
        ? [column + 1]
        : [],
    ),
  )

/** What the values of a table say about their decimal mark. */
const marksOf = ({ rows }: Model) =>
  together(
    rows.flatMap(({ values }) =>
      values.flatMap(({ cell, isName }) =>
        isName ? [] : cell.words.map(({ text }) => markIn(text)),
      ),
    ),
  )

interface MarkedTable {
  readonly region: Area
  readonly marks: Marks
}
const markedTables = new WeakMap<Paper, Map<number, Promise<readonly MarkedTable[]>>>()

/** The tables of a page with the decimal marks of their values. */
export function tableMarks(paper: Paper, page: number): Promise<readonly MarkedTable[]> {
  const pages = markedTables.get(paper) ?? new Map<number, Promise<readonly MarkedTable[]>>()
  markedTables.set(paper, pages)
  const known = pages.get(page)
  if (known) return known
  const made = (async () => {
    const { grid, turns, sideOf } = await sidesOf(paper, page, notRunning)
    const found: MarkedTable[] = []
    for (const [turn, own] of turns) {
      const [first] = own
      if (!first || own.length < 3) continue
      const { scale, all } = await sideOf(turn, first)
      for (const { model } of all)
        found.push({ region: regionOn({ grid, scale, turn }, model.area), marks: marksOf(model) })
    }
    return found
  })()
  pages.set(page, made)
  return made
}

/** What a picture of a row shows. */
function regionsOf(
  { names, group, values }: Row,
  row: TableRow,
  { title }: Model,
  reader: CellReader,
): readonly CitedRegion[] {
  const place = unionOf(row.values.map(({ region }) => region))
  const headings = new Set(values.flatMap(({ table }) => table.headings))
  const part = (role: CitedRole, cell: Cell): CitedRegion => ({ role, ...reader.regionOf(cell) })
  return [
    ...(place ? [{ role: 'place' as const, ...place }] : []),
    // Headings of an earlier page are not in this picture.
    ...names.filter(reader.isOwn).map((cell) => part('label', cell)),
    ...[...headings].filter(reader.isOwn).map((cell) => part('heading', cell)),
    ...(title && reader.isOwn(title) ? [part('title', title)] : []),
    ...(group && reader.isOwn(group) ? [part('context', group)] : []),
  ]
}

/** Another font changes the picture. The words are those of the file. */
const isAboutFont = (note: string) => note.startsWith('The file omits the font')

interface Fitting {
  readonly rows: readonly Row[]
  readonly levels: readonly number[]
  /** The same rows with all of their values. */
  readonly from: readonly Row[]
}

/** The values of a row whose headings fit best. */
function closestIn(look: Look, row: Row, heading: readonly string[]) {
  const all = row.values.flatMap((value) => {
    const { rows, levels } = fitting(look, [{ ...row, values: [value] }], { row: [], heading })
    return rows.flatMap(({ values }, i) =>
      values.map((one) => ({ value: one, level: levels[i] ?? 0 })),
    )
  })
  const best = Math.max(0, ...all.map(({ level }) => level))
  return all.flatMap(({ value, level }) => (level === best ? [value] : []))
}

/** The rows and values with the asked names, each row with how well it fits. */
function fitting(look: Look, rows: readonly Row[], asked: Asked, isClosest = false): Fitting {
  const cells = cellsOf(look.lines)
  const alone = aloneIn(look)
  const kept: Row[] = []
  const from: Row[] = []
  const levels: number[] = []
  for (const row of rows) {
    let level = 0
    const read = row.values.flatMap((value) => {
      const { cell, table } = value
      const names = row.group ? { ...table, context: row.group } : table
      const fits = compared(asked, names, besideOf(cells, alone, cell, names))
      return isFit(fits.row) && isFit(fits.heading) ? [{ ...fits, value }] : []
    })
    const values = (isClosest ? closestOf(read) : read).map(({ value, ...fits }): Value => {
      const { table } = value
      const own = Math.min(fits.row?.level ?? 3, fits.heading?.level ?? 3)
      level = Math.max(level, own)
      // When the question says both names, most doubts about them say nothing more, as in `cite`.
      return asked.row.length && asked.heading.length && own === 3
        ? { ...value, table: { ...table, doubts: table.doubts.filter((one) => serious.has(one)) } }
        : value
    })
    if (!values.length) continue
    kept.push({ ...row, values })
    from.push(row)
    levels.push(level)
  }
  return { rows: kept, levels, from }
}

/** The headings over the names of the rows, when most rows have one name for each of them. */
function nameHeadings({ rows }: Model): readonly string[] | undefined {
  const tops = [
    ...new Set(
      rows.flatMap(({ values }) =>
        values.flatMap(({ table }) => [...table.corner, ...table.headings]),
      ),
    ),
  ]
  const known = new Map<string, number>()
  for (const { names, values } of rows) {
    if (!names.length) continue
    const heads = names.map((name) => {
      const own = values.find(({ cell }) => cell.x === name.x && cell.y === name.y)
      if (own?.table.headings.length) return textsIn(own.table.headings).join(' ')
      const over = tops.filter(
        (cell) => shared(spanOf(cell), spanOf(name)) > 0 && bottomOf(cell) <= name.y,
      )
      const lowest = Math.max(...over.map(({ y }) => y))
      return over.find(({ y }) => y === lowest)?.text ?? ''
    })
    const key = heads.join('\n')
    known.set(key, (known.get(key) ?? 0) + 1)
  }
  const [most] = [...known].sort(([, a], [, b]) => b - a)
  if (!most || 2 * most[1] < rows.length) return
  const heads = most[0].split('\n')
  return heads.every(Boolean) && new Set(heads).size === heads.length ? heads : undefined
}

function tableOf(
  page: number,
  { width, height }: { readonly width: number; readonly height: number },
  region: PageTable['region'],
  model: Model,
  kind: PageTable['kind'],
  kept: readonly Row[],
  reader: CellReader,
  doubts: readonly string[],
  mark: DecimalMark | undefined,
): PageTable {
  const { title, columns, remarks, left } = model
  const all = withOwnUnits(
    kept.flatMap(({ values }) =>
      values.map((value): TableValue => {
        const made = { ...reader.read(value, title, mark), column: value.column + 1 }
        return doubts.length ? { ...made, sure: false, notes: [...made.notes, ...doubts] } : made
      }),
    ),
    mark,
  )
  let next = 0
  const rows = kept.map(({ names, group, values }): TableRow => {
    const read = all.slice(next, next + values.length)
    next += values.length
    const count = Map.groupBy(read, ({ heading }) => heading.join('\n'))
    return {
      row: textsIn(names),
      ...(group ? { group: group.text } : {}),
      values: read.map((value) => {
        const same = value.heading.length ? count.get(value.heading.join('\n'))?.length : 1
        return same === 1 || same === undefined
          ? value
          : {
              ...value,
              sure: false,
              notes: [
                ...value.notes,
                `${same} cells of this row have the heading ${quoted(value.heading.join(' > '))}.`,
              ],
            }
      }),
    }
  })
  const heads = nameHeadings(model)
  const open = left.filter(({ text }) => !heads?.some((head) => head.includes(text)))
  const names = [
    ...Map.groupBy(
      rows.filter(({ row }) => row.length),
      ({ row, group = '' }) => [group, ...row].join('\n'),
    ).values(),
  ].filter(({ length }) => length > 1)
  const shown = names
    .slice(0, mostNamed)
    .map((same) => `${same.length} rows are called ${quoted(same[0]?.row.join(' > ') ?? '')}`)
  return {
    page,
    size: { width, height },
    region,
    ...(title ? { title: title.text } : {}),
    kind,
    columns: columns.map(textsIn),
    ...(heads ? { nameHeadings: heads } : {}),
    rows,
    notes: [
      ...doubts,
      ...(remarks.length ? [`Not read as rows: ${someOf(remarks)}.`] : []),
      ...(open.length ? [`These texts found no place in the table: ${someOf(open)}.`] : []),
      ...(names.length
        ? [`${shown.join(', ')}${names.length > mostNamed ? ' and others too' : ''}.`]
        : []),
    ],
  }
}
