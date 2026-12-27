import { throwIfAborted } from '../abort.ts'
import type { Area } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import type { PdfPages } from '../pdf-pages/index.ts'
import { openedBytes } from '../pdf-pages/opened.ts'
import type { SizeOptions } from '../view/model-sizes.ts'
import { askedOf, wordsOn } from './ask.ts'
import type { Cell } from './cells.ts'
import { quoted } from './choose.ts'
import { openPaper } from './cite.ts'
import { Surroundings } from './context.ts'
import {
  type DecimalMark,
  type Marks,
  markFor,
  markIn,
  pageMarks,
  together,
} from './decimal-mark.ts'
import { placed } from './direction.ts'
import { type Asked, compared, isFit } from './fits.ts'
import { type Host, openFile } from './host.ts'
import { aloneIn, besideOf } from './name-search.ts'
import { serious } from './named-page.ts'
import { notesOfWords } from './notes.ts'
import { pairLines } from './pair-lines.ts'
import { Paper, unionOf, type Word } from './paper.ts'
import { drawCited } from './picture.ts'
import { cellsOf } from './places.ts'
import { firstRow } from './support.ts'
import type { Look } from './table.ts'
import { type Model, modelsOf, type Row, type Value } from './table-model.ts'
import type { PageTable, TableRow, TablesAnswer, TablesOptions, TableValue } from './table-types.ts'
import { CellReader, regionOn, textsIn, unknownLetters, withOwnUnits } from './table-values.ts'
import type { Turn } from './turn.ts'
import type { CitedPicture, CitedRegion, CitedRole, PictureOptions } from './types.ts'
import { gaps, pagesOf, unreadOf } from './value.ts'

export const noPdf = 'This file is no PDF. Tables are read from the stored words of PDF pages.'

/** Words of one direction that are looked at, those next to its first one. */
const mostWords = 6000
export const usualCells = 20_000
/** Names of rows that a note shows. */
const mostNamed = 5
/** Pairs of a name and a value that make a list. One of them is a line of a text. */
const leastPairs = 2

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
  /** For each heading of `beside`, the values of the whole row that fit it best. */
  readonly beside: readonly (readonly TableValue[])[]
  /** The columns that have a number in some row of the table. */
  readonly numeric: ReadonlySet<number>
}

/** Collects these parts for the rows of an answer. */
export interface Wanted {
  readonly rows: WeakMap<TableRow, RowParts>
  readonly beside: readonly (readonly string[])[]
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
  let left = maxCells
  let stopped: number | undefined
  let last: { readonly page: number; readonly columns: number } | undefined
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
    if (asked) {
      // A table can only have the names when the page has their words.
      const has = wordsOn(text.words.map((word) => ({ ...word, turn: 0 })))
      if ((asked.row.length && !has(asked.row)) || (asked.heading.length && !has(asked.heading))) {
        paper.forget(number)
        continue
      }
    }
    const read = await readPage(paper, number, asked, left, wanted)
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

async function readPage(
  paper: Paper,
  page: number,
  asked: Asked | undefined,
  most: number,
  wanted: Wanted | undefined,
) {
  const grid = await paper.grid(page)
  const text = await paper.text(page)
  const words = placed(text.words, grid)
  const around = new Surroundings(paper, page, grid, words)
  const tables: Fitted[] = []
  let [cells, any, stopped] = [0, false, false]
  const turns = Map.groupBy(words, ({ turn }) => turn)
  for (const [turn, own] of turns) {
    const [first] = own
    // A table has at least two names and a value.
    if (!first || own.length < 3) continue
    const { look, scale } = await around.look(turn, first)
    const colors = await paper.colors(page)
    const rules = paper.rules.get(`${page} 0`)
    const reader = new CellReader({ look, scale, turn, grid, text, words, colors, rules })
    for (const { model, kind } of tablesIn(look)) {
      any = true
      const kept: Fitting = asked
        ? fitting(look, model.rows, asked)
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
        ...found.filter((note) => note !== unknownLetters && !isAboutFont(note)),
        ...reader.nameNotes('title', model.title ? [model.title] : []),
      ]
      const mark = markFor(marksOf(model), pageMarks(text.words))
      const table = tableOf(page, grid, region, model, kind, kept.rows, reader, doubts, mark)
      tables.push({ levels: kept.levels, table })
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
          beside: wanted.beside.map((heading) =>
            closestIn(look, whole, heading).map((value) => ({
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
  return { tables, cells, any, stopped, dense }
}

const tablesIn = (look: Look) => {
  const kinds = (models: readonly Model[]) =>
    models.flatMap((model) => {
      const kind = kindOf(model)
      return kind ? [{ model, kind }] : []
    })
  const found = kinds(modelsOf(look))
  const taken = new Set(found.flatMap(({ model }) => wordsIn(model)))
  return [...found, ...kinds(pairLines(look, taken))]
}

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
    const grid = await paper.grid(page)
    const words = placed((await paper.text(page)).words, grid)
    const around = new Surroundings(paper, page, grid, words)
    const found: MarkedTable[] = []
    for (const [turn, own] of Map.groupBy(words, (word) => word.turn)) {
      const [first] = own
      if (!first || own.length < 3) continue
      const { look, scale } = await around.look(turn, first)
      for (const { model } of tablesIn(look))
        found.push({ region: regionOn({ grid, scale, turn }, model.area), marks: marksOf(model) })
    }
    return found
  })()
  pages.set(page, made)
  return made
}

/** All words of a table with its names. */
const wordsIn = ({ title, columns, rows }: Model) =>
  [
    ...(title ? [title] : []),
    ...columns.flat(),
    ...rows.flatMap(({ names, values }) => [...names, ...values.map(({ cell }) => cell)]),
  ].flatMap(({ words }) => words)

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
    ...names.map((cell) => part('label', cell)),
    ...[...headings].map((cell) => part('heading', cell)),
    ...(title ? [part('title', title)] : []),
    ...(group ? [part('context', group)] : []),
  ]
}

/** Another font changes the picture. The words are those of the file. */
const isAboutFont = (note: string) => note.startsWith('The file omits the font')

/** "Contents" over a list, or dots from the names to numbers that grow from row to row. */
function isContents({ title, columns, rows }: Model) {
  if (
    [title, ...columns.flat()].some((cell) => cell && /^(?:table of )?contents$/iu.test(cell.text))
  )
    return true
  const dotted = rows.filter(
    ({ names, values }) =>
      names.some(({ text }) => /\.{5}/u.test(text)) || values.some(({ cell }) => cell.led),
  ).length
  const pages = rows.flatMap(({ values }) => values.flatMap(({ cell: { text } }) => text || []))
  return (
    dotted > 0 &&
    pages.every((text, i) => /^\d{1,4}$/u.test(text) && !(+text < +(pages[i - 1] ?? 0)))
  )
}

/**
 * What a model is. Two columns of running text, the words of a drawing and the foot of a page stand
 * in rows too. So a table without lines has headings or numbers, and a list has colons or numbers.
 */
function kindOf(model: Model): PageTable['kind'] | undefined {
  const values = model.rows.flatMap((row) => row.values)
  const filled = values.filter(({ empty, isName }) => !empty && !isName)
  const isMost = (test: (value: Value) => boolean) =>
    filled.length > 0 && 2 * filled.filter(test).length >= filled.length
  // Nobody can use a table whose letters are not known. A note says that the page has such ones.
  if (isMost(({ cell: { text } }) => 2 * (text.split('\ufffd').length - 1) > text.length)) return
  const isNumber = ({ cell }: Value) => cell.value
  const hasHeading = ({ table }: Value) => table.headings.length > 0
  const isPair = ({ table: { label } }: Value) => /[:：=]$/u.test(label.at(-1)?.text ?? '')
  if (model.list)
    return filled.filter(({ table }) => table.label.length).length >= leastPairs
      ? 'list'
      : undefined
  if (isContents(model) || values.length < 2) return
  // The numbers along the axis of a chart stand in one row, and nothing names them.
  const isWord = ({ text }: Cell) => /\p{L}/u.test(text)
  if (
    model.rows.length < 2 &&
    ![...model.columns.flat(), ...model.rows.flatMap(({ names }) => names)].some(isWord)
  )
    return
  if (model.columns.length === 1 && !model.drawn && !filled.some(hasHeading))
    return filled.length >= leastPairs && (isMost(isPair) || isMost(isNumber)) ? 'list' : undefined
  // One cell without a heading, such as "MADE IN | CHINA" on a label.
  if (filled.length < 2 && !filled.some(hasHeading)) return
  return filled.length && (model.drawn || isMost(hasHeading) || isMost(isNumber))
    ? 'table'
    : undefined
}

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
function fitting(look: Look, rows: readonly Row[], asked: Asked): Fitting {
  const cells = cellsOf(look.lines)
  const alone = aloneIn(look)
  const kept: Row[] = []
  const from: Row[] = []
  const levels: number[] = []
  for (const row of rows) {
    let level = 0
    const values = row.values.flatMap((value): Value[] => {
      const { cell, table } = value
      const fits = compared(asked, table, besideOf(cells, alone, cell, table))
      if (!isFit(fits.row) || !isFit(fits.heading)) return []
      const own = Math.min(fits.row?.level ?? 3, fits.heading?.level ?? 3)
      level = Math.max(level, own)
      // When the question says both names, most doubts about them say nothing more, as in `cite`.
      return asked.row.length && asked.heading.length && own === 3
        ? [
            {
              ...value,
              table: { ...table, doubts: table.doubts.filter((one) => serious.has(one)) },
            },
          ]
        : [value]
    })
    if (!values.length) continue
    kept.push({ ...row, values })
    from.push(row)
    levels.push(level)
  }
  return { rows: kept, levels, from }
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
  const { title, columns } = model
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
    rows,
    notes: [
      ...doubts,
      ...(names.length
        ? [`${shown.join(', ')}${names.length > mostNamed ? ' and others too' : ''}.`]
        : []),
    ],
  }
}
