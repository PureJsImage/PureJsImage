import { combineAbortSignals } from '../abort.ts'
import { quoted } from '../cite/choose.ts'
import { askFile, type Known, openPaper, questionOf } from '../cite/cite.ts'
import { strikeNote } from '../cite/crossed.ts'
import { type Host, identify, type OpenedFile, openFile } from '../cite/host.ts'
import { isAboutRows } from '../cite/names-notes.ts'
import { isAboutPicture } from '../cite/notes.ts'
import { namesOnly } from '../cite/page-search.ts'
import { copyPicture } from '../cite/picture.ts'
import { isNoNumber, isUnclearSign, isUnit, printed } from '../cite/printed.ts'
import { firstRow } from '../cite/support.ts'
import type { LastSide } from '../cite/table-sides.ts'
import type { Citation, CiteAnswer, CitedRole, CiteOptions } from '../cite/types.ts'
import { commonUnit, unitColumn, unitsIn } from '../cite/units.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { checkHost } from '../host-globals.ts'
import { type CheckedAsk, type CheckedJob, type CheckedValue, isInRow } from './job.ts'
import type { Answer, CollectOptions, FileAnswers } from './types.ts'
import { compareNumbers, moved, stepsBetween } from './units.ts'

/** A file of a run. */
export interface Entry {
  /** Its name in the folder. */
  readonly name: string
  readonly host: Host
  readonly companions?: Set<string>
}

const defaultSeconds = 300
const mostSeconds = 86_400
/** Words of all pages of a file that stay in memory for the next question. */
const keptWords = 200_000
const mostObjects = 500

type Reading = Pick<CiteOptions, 'limits' | 'fonts' | 'signal' | 'name'>
interface Opened {
  readonly file: OpenedFile
  readonly known: Known
  readonly options: Reading
  readonly last?: LastSide
}
interface Draft extends Omit<Answer, 'file' | 'name' | 'min' | 'max' | 'within'> {
  /** The limits in its own row, when the job gives their headings. */
  readonly limits?: { readonly min?: Draft; readonly max?: Draft }
}

const textsOf = ({ regions }: Citation, role: CitedRole) =>
  regions.flatMap((part) => (part.role === role && part.text ? [part.text] : []))

/** Whether two places of a page stand in one row. */
function isBeside(a: Citation, b: Citation) {
  const [[one], [other]] = [a.regions, b.regions]
  if (!one || !other || a.picture.page !== b.picture.page || a.turn !== b.turn) return false
  const side = a.turn === 90 || a.turn === 270
  const [from, to] = side ? [one.x, one.x + one.width] : [one.y, one.y + one.height]
  const [start, end] = side ? [other.x, other.x + other.width] : [other.y, other.y + other.height]
  return Math.min(to, end) - Math.max(from, start) > 0.5 * Math.min(to - from, end - start)
}

interface UnitCell {
  readonly text: string
  readonly citation: Citation
  readonly note: string | undefined
}

/** The unit in the column for units, when the table reader found the row of the number. */
function unitIn(places: readonly (Citation | undefined)[]): UnitCell | undefined {
  const [unit, ...others] = places
  const text = unit?.regions[0]?.text
  if (!unit || !text) return
  // One unit for several rows is usual.
  // A recognized unit under an explicit unit heading confirms the first row.
  const [doubt] = unit.notes.filter(
    (note) =>
      !isAboutRows(note) &&
      !isAboutPicture(note) &&
      !(isUnit(text) && note.endsWith(`: ${firstRow}. Look at the page.`)),
  )
  const note = strikeNote(unit.notes) ?? (others.length ? 'The row has several units.' : doubt)
  return { text, citation: unit, note: note && `Check the unit ${quoted(text)}. ${note}` }
}

/** Look for the unit in a column of its own, in the row of a number. */
async function unitBeside(
  { file, known, options }: Opened,
  citation: Citation,
): Promise<UnitCell | undefined> {
  const row = textsOf(citation, 'label')
  const { page } = citation.picture
  if (!row.length || page === undefined || !known.paper) return
  const heading = citation.regions.find((part) => part.role === 'heading')
  const above = heading?.page
  const words = (await known.paper?.text(above ?? page))?.words
  const name = words?.find((word) => unitColumn.test(word.text))
  if (!name) return
  const asked = { ...options, row, heading: name.text, page }
  const { found, citations } = await askFile(file, await questionOf(asked), asked, known)
  const matches = citations.filter(
    (unit) =>
      isBeside(citation, unit) && textsOf(unit, 'heading').some((text) => unitColumn.test(text)),
  )
  const [unit] = matches
  const text = unit?.regions[0]?.text
  if (!unit || !text) return
  const note =
    found !== 'yes' || matches.length !== 1
      ? `Check the unit ${quoted(text)}. ${strikeNote(unit.notes) ?? 'Its place in the row is uncertain.'}`
      : undefined
  return { text, citation: unit, note }
}

/** The number at the start of a longer text, as in "1.0 W in this band." */
function startOf(text: string) {
  const words = text.trim().split(/\s+/u)
  for (const count of [2, 1]) {
    const part = words.slice(0, count).join(' ')
    const read =
      words.length > count && printed(part, { text: part, likeness: 'same', words: [] }, [])
    if (read && 'value' in read) return read.value
  }
  return
}

/** A list or a sentence that the next line goes on with. */
const isCut = (text: string) =>
  /(?:[,;，、；&/(]|\s(?:and|or|of|the|with|for))$/iu.test(text.trim())

interface Read {
  readonly value?: number | string
  readonly unit?: string
  readonly fileUnit?: string
  /** Why it is not certain. */
  readonly note?: string
  readonly citation?: Citation
}

function titleUnit(citation: Citation) {
  const [unit, ...others] = textsOf(citation, 'title').flatMap(unitsIn)
  return others.length ? undefined : unit
}

/** The number of a place in the unit of the job. */
async function numberOf(
  opened: Opened,
  citation: Citation,
  wanted: string | undefined,
  inRow: readonly (Citation | undefined)[] | undefined,
): Promise<Read> {
  const { value: read, regions } = citation
  const text = regions[0]?.text
  if (wanted === undefined) {
    const { value = text, unit } = read ?? {}
    return {
      ...(value === undefined ? {} : { value }),
      ...(unit ? { unit } : {}),
      ...(typeof value === 'string' && isCut(value)
        ? { note: 'The text ends in the middle, so it can go on in the next line.' }
        : {}),
    }
  }
  if (!read) {
    if (citation.notes.some(isNoNumber)) return text ? { value: text } : {}
    const start = startOf(text ?? '')
    const steps = stepsBetween(start?.unit ?? '1', wanted)
    const note = 'The job asks for a number, and this is not one number.'
    // An empty cell has a note already.
    if (!text && citation.notes.length) return {}
    if (!start || steps === undefined) return { ...(text ? { value: text } : {}), note }
    return {
      value: moved(start.value, steps),
      unit: wanted,
      ...(start.unit ? { fileUnit: start.unit } : {}),
      note: `${note} The first one in it is in the table.`,
    }
  }
  const { value } = read
  const isPure = read.unit === undefined || read.unit === '1' || read.unit === 'ratio'
  const beside =
    read.kind !== 'words' ? undefined : inRow ? unitIn(inRow) : await unitBeside(opened, citation)
  const extra = beside ? { citation: beside.citation } : {}
  if (beside?.note) return { value, ...extra, fileUnit: beside.text, note: beside.note }
  const names = [...textsOf(citation, 'heading'), ...textsOf(citation, 'title')].join(' ')
  // The job says which unit it wants, so the only unit of the title can count for this column.
  const { unit: fileUnit = titleUnit(citation), why } = commonUnit([
    ...(!isPure && read.unit
      ? [{ unit: read.unit, place: `the reading in ${quoted(read.unit)}` }]
      : []),
    ...(beside ? [{ unit: beside.text, place: `the unit column ${quoted(beside.text)}` }] : []),
  ])
  if (why) return { value, ...extra, note: why }
  if (
    fileUnit &&
    /^[A-Z]$/u.test(fileUnit) &&
    /\b(?:model|type|serial|group|class|version|code|id)\b/iu.test(names) &&
    !beside &&
    !text?.endsWith(fileUnit)
  )
    return { value, note: `Check whether ${quoted(fileUnit)} is part of a name or a unit.` }
  if (wanted === '1' && !fileUnit) return { value, unit: wanted }
  if (fileUnit === undefined)
    return {
      value,
      note: `No unit was found for this number. Look whether it is in ${quoted(wanted)}.`,
    }
  const steps = stepsBetween(fileUnit, wanted)
  const more = { fileUnit, ...extra }
  if (steps === undefined)
    return {
      value,
      unit: fileUnit,
      ...more,
      note:
        wanted === '1'
          ? `The file gives ${quoted(fileUnit)}, and the job says that this number has no unit.`
          : `The file gives ${quoted(fileUnit)}, and this cannot be converted to ${quoted(wanted)}.`,
    }
  const converted = moved(value, steps)
  if (outOfRange(converted)) return { value: converted, unit: wanted, ...more, note: rangeNote }
  return { value: converted, unit: wanted, ...more }
}

interface Found extends Pick<CiteAnswer, 'found' | 'reason' | 'picture'> {
  readonly item?: string
  readonly check?: string
  readonly citations: readonly Citation[]
  /** The cells below "Unit" in its row, when the table was read as a whole. */
  readonly units?: readonly (Citation | undefined)[]
}

/** One answer of `cite` as a line of the table. */
async function lineOf(
  opened: Opened,
  { found, reason, item, picture, citations, units, check }: Found,
  unit: string | undefined,
): Promise<Draft> {
  const [first] = citations
  const named = item === undefined ? {} : { item }
  if (found === 'no' || !first) {
    const state = found === 'no' ? await absent(opened) : 'unclear'
    // A job cannot take a reader for scans.
    const note = reason.replaceAll(', or set "words" to read it.', '.')
    return { ...named, state, notes: [note], citations: [] }
  }
  const { page } = first.picture
  const [text, row, heading] = [
    first.regions[0]?.text,
    textsOf(first, 'label').join(' > '),
    textsOf(first, 'heading').join(' > '),
  ]
  const facts = {
    ...named,
    ...(text === undefined ? {} : { text }),
    ...(page === undefined ? {} : { page }),
    ...(row ? { row } : {}),
    ...(heading ? { heading } : {}),
    ...(picture ? { picture } : {}),
  }
  const uncertain = !first.value && first.notes.some(isUnclearSign)
  // No number stands for several places.
  if (found === 'unclear')
    return {
      ...facts,
      state: uncertain && citations.length === 1 ? 'look' : 'unclear',
      notes: [
        reason,
        ...first.notes.filter((one) => !isAboutPicture(one) && !reason.includes(one)),
      ],
      citations,
    }
  const { note, citation, ...number }: Read = uncertain
    ? {}
    : await numberOf(opened, first, unit, units)
  const notes = [
    ...first.notes.filter(
      // The citation keeps these. Without a unit in the job, the words are the answer.
      (one) => !isAboutPicture(one) && !(unit === undefined && isNoNumber(one) && !uncertain),
    ),
    ...(note === undefined ? [] : [note]),
    ...(check ? [check] : []),
  ]
  return {
    ...facts,
    ...number,
    state: notes.length ? 'look' : 'yes',
    notes,
    citations: [first, ...(citation ? [citation] : [])],
  }
}

/** Whether a page has words, and whether the words of a page stayed unread. A scan has neither. */
async function wordsOf({ known: { paper } }: Opened) {
  let [some, unread] = [!paper, false]
  for (let page = 1; paper && page <= paper.count; page++) {
    const text = await paper.text(page)
    some ||= text.words.length > 0
    unread ||= text.unread !== undefined
  }
  return { some, unread }
}
/** Without all of its words, a file does not say what is missing in it. */
async function absent(opened: Opened) {
  const { some, unread } = await wordsOf(opened)
  if (!some || unread) return 'unclear'
  const { paper } = opened.known
  const pages = Array.from({ length: paper?.count ?? 0 }, (_, i) => i + 1)
  return (await paper?.unreadPictures(pages))?.length ? 'unclear' : 'no'
}

interface Tried {
  readonly lines: readonly Draft[]
  /** Whether the file has the heading over the names. Another question can fit better when it has not. */
  readonly fits: boolean
}
const fitting = (...lines: readonly Draft[]): Tried => ({ lines, fits: true })

/** The limit in the row of a value. Several places under its heading give none. */
async function limitIn(
  opened: Opened,
  places: readonly (Citation | undefined)[],
  units: readonly (Citation | undefined)[] | undefined,
  unit: string | undefined,
): Promise<Draft | undefined> {
  const [first, ...others] = places
  if (!first || others.length) return
  // One limit for several rows is usual.
  const limit = { ...first, notes: first.notes.filter((note) => !isAboutRows(note)) }
  const strike = strikeNote(limit.notes)
  return lineOf(
    opened,
    {
      found: strike ? 'unclear' : 'yes',
      reason: strike ?? '',
      citations: [limit],
      ...(units ? { units } : {}),
    },
    unit,
  )
}

/** A line for each value of a table with the names of the question, and the limits of its row. */
async function valuesOf(
  opened: Opened,
  { options: asked, each, question }: CheckedAsk,
  { unit, min, max }: Pick<CheckedValue, 'unit' | 'min' | 'max'>,
): Promise<Tried> {
  const { file, known, options } = opened
  if (!known.paper)
    throw invalidInput('"each": "value" reads the tables of PDF pages. This file has none.')
  const { citeEach } = await import('../cite/each-value.ts')
  const sides = [
    ['min', min],
    ['max', max],
  ] as const
  const beside = sides.flatMap(([side, bound]) =>
    isInRow(bound) ? [{ side, heading: bound.heading }] : [],
  )
  const { values, rest } = await citeEach(
    known.paper,
    known.identity,
    question.named ?? { row: [], heading: [] },
    beside.map(({ heading }) => heading),
    asked.page,
    // A voltage in the row of a power is another quantity.
    (value) =>
      unit !== undefined &&
      value.unit !== undefined &&
      stepsBetween(value.unit, unit) === undefined,
    each === 'row',
    file.platform,
    { ...asked, ...options },
    opened.last,
  )
  const lines: Draft[] = []
  for (const { citation, value, page, beside: found, ...one } of values) {
    const line = await lineOf(opened, { ...one, citations: citation ? [citation] : [] }, unit)
    const limits: { min?: Draft; max?: Draft } = {}
    for (const [i, { side }] of beside.entries()) {
      const limit = await limitIn(opened, found[i] ?? [], one.units, unit)
      if (limit) limits[side] = limit
    }
    lines.push({
      ...line,
      // Without a citation, the line still says what stands there.
      ...(citation ? {} : { page, text: value.text }),
      limits,
      citations: [
        ...line.citations,
        ...Object.values(limits).flatMap((limit) => limit.citations.slice(0, 1)),
      ],
    })
  }
  if (rest || !lines.length)
    lines.push({
      state: lines.length ? 'unclear' : await absent(opened),
      notes: [rest],
      citations: [],
    })
  return { lines, fits: values.length > 0 }
}

/** One question. With `each` it has a line for every row, value or object. */
async function linesOf(
  opened: Opened,
  { options: asked, each, question }: CheckedAsk,
  { unit, min, max }: CheckedValue,
): Promise<Tried> {
  const { file, known, options } = opened
  const whole = { ...asked, ...options }
  if (each === 'place' && question.recipe?.by === 'request') {
    const { placeLines } = await import('./places.ts')
    return fitting(...placeLines(await askFile(file, question, whole, known), unit))
  }
  if (each === 'value' || each === 'row')
    return valuesOf(opened, { options: asked, each, question }, { unit, min, max })
  if (each === undefined) {
    const answer = await askFile(file, question, whole, known)
    // The other places of a clear answer fit less well.
    const citations = answer.found === 'yes' ? answer.citations.slice(0, 1) : answer.citations
    return fitting(await lineOf(opened, { ...answer, citations }, unit))
  }
  const lines: Draft[] = []
  if (each === 'object') {
    const { recipe } = question
    if (recipe?.by !== 'program') throw invalidInput('"each": "object" needs a program.')
    const { objectsOf } = await import('../cite/samples.ts')
    const objects = await objectsOf(file, recipe.choice, recipe, options)
    for (const object of objects.slice(0, mostObjects)) {
      const one = { ...whole, object }
      const answer = await askFile(file, await questionOf(one), one, known)
      lines.push(await lineOf(opened, { ...answer, item: `${object}` }, unit))
    }
    if (!objects.length)
      lines.push({ state: 'no', notes: ['The program found no object.'], citations: [] })
    if (objects.length > mostObjects)
      lines.push({
        state: 'unclear',
        notes: [`Only the first ${mostObjects} of ${objects.length} objects are here.`],
        citations: [],
      })
    return fitting(...lines)
  }
  if (!known.paper)
    throw invalidInput('"each" with a heading reads the tables of PDF pages. This file has none.')
  const { citeRows } = await import('../cite/rows-below.ts')
  const { near, page } = whole
  const { rows, rest, named } = await citeRows(
    known.paper,
    known.identity,
    question.named?.heading ?? [],
    each,
    { near, page },
    file.platform,
    whole,
    [min, max].map((bound) => (isInRow(bound) ? bound.heading : undefined)),
  )
  for (const { citation, beside = [], ...row } of rows) {
    const line = await lineOf(opened, { ...row, citations: citation ? [citation] : [] }, unit)
    const limits: { min?: Draft; max?: Draft } = {}
    const citations = [...line.citations]
    for (const [i, side] of (['min', 'max'] as const).entries()) {
      const limit = await limitIn(opened, [beside[i]], undefined, unit)
      if (!limit) continue
      limits[side] = limit
      citations.push(...limit.citations.slice(0, 1))
    }
    lines.push({ ...line, limits, citations })
  }
  if (rest || !lines.length)
    lines.push({
      state: lines.length ? 'unclear' : await absent(opened),
      notes: [rest],
      citations: [],
    })
  return { lines, fits: named }
}

const order = ['yes', 'look', 'unclear', 'no', 'failed'] as const
const rankOf = (lines: readonly Draft[]) =>
  Math.min(...lines.map(({ state }) => order.indexOf(state)))

/** Try the questions of a value in their order until one has a certain answer. */
async function drafted(opened: Opened, value: CheckedValue): Promise<readonly Draft[]> {
  const all: Tried[] = []
  for (const ask of value.asks) {
    const one = await linesOf(opened, ask, value)
    all.push(one)
    if (one.fits && one.lines.some(({ state }) => state === 'yes')) break
  }
  const tried = all.map(({ lines }) => lines)
  const no = order.indexOf('no')
  // Rows without the heading that was asked for are better than nothing, and worse than any other.
  const ranks = all.map(({ lines, fits }) => {
    const rank = rankOf(lines)
    return fits || rank >= no ? rank : no - 0.5
  })
  const at = ranks.indexOf(Math.min(...ranks))
  const best = tried[at] ?? []
  if (value.asks.length < 2) return best
  if (ranks[at] !== no) return best.map((line) => ({ ...line, question: at + 1 }))
  const notes = tried.flatMap((lines, i) =>
    lines.flatMap((line) => line.notes.map((note) => `Question ${i + 1}: ${note}`)),
  )
  return [{ state: 'no', notes, citations: [] }]
}

const rangeNote =
  'The converted number is outside the range of JavaScript numbers. Check the digits or choose another unit.'
const outOfRange = (value: number | string) =>
  typeof value === 'string' &&
  (!Number.isFinite(Number(value)) || (Number(value) === 0 && compareNumbers(value, 0) !== 0))

/** Keep the group and quantity when comparing headings such as "Power (W)" and "Power limit". */
function sameColumns(line: Draft, limit: Draft) {
  const column = (one: Draft) => {
    const names = (one.heading ?? '').split(' > ')
    const quantity = (names.pop() ?? '')
      .replace(/[([]([^()[\]]+)[)\]]/gu, (text, unit: string) => (isUnit(unit) ? '' : text))
      .replace(/\b(?:measured|reading|result|limit|minimum|maximum|min|max)\b/giu, '')
      .trim()
    return { group: names.join(' > '), quantity }
  }
  const a = column(line),
    b = column(limit)
  return a.group === b.group && (!a.quantity || !b.quantity || a.quantity === b.quantity)
}

/**
 * A limit without `each` is one place that the job names, and counts for all lines. With `each`,
 * a row can move between tables, and only a unique name in the same group identifies it.
 */
function limitFor(line: Draft, lines: readonly Draft[], value: CheckedValue, other: CheckedValue) {
  const each = (question: CheckedValue, result: Draft) =>
    question.asks[(result.question ?? 1) - 1]?.each
  const [only] = lines
  if (lines.length === 1 && only && !each(other, only)) return only
  const matches = lines.filter((limit) => {
    if (each(other, limit) !== each(value, line)) return false
    if (line.item !== limit.item || (each(other, limit) && !line.item)) return false
    if (!line.page || !limit.page) return true
    if (line.row !== limit.row) return false
    return sameColumns(line, limit)
  })
  return matches.length === 1 ? matches[0] : undefined
}

/** A reader can apply a scale before it returns a sample. Printed digits stay exact. */
function calculated(line: Draft) {
  const value = line.citations[0]?.value
  return value && value.kind !== 'words'
}

/** Compare a value with its limits. An uncertain number gives no answer, only a hint for the reader. */
function compared(
  value: CheckedValue,
  { limits, ...line }: Draft,
  all: ReadonlyMap<string, readonly Draft[]>,
  job: CheckedJob,
) {
  const { min, max, unit = '1' } = value
  if ((min ?? max) === undefined || line.value === undefined) return line
  const bounds: Partial<Record<'min' | 'max', number | string>> = {}
  const notes: string[] = []
  let [isSure, isKnown, isWithin] = [line.state === 'yes', line.unit === unit, true]
  // The line of an uncertain limit says so itself. Any other doubt has to stand in this line.
  let isOpen = false
  for (const [side, bound] of [
    ['min', min],
    ['max', max],
  ] as const) {
    if (bound === undefined) continue
    let limit: number | string
    let computed = calculated(line)
    if (typeof bound === 'number') limit = bound
    else if (typeof bound === 'object' && 'exact' in bound) limit = bound.exact
    else {
      const isOwn = isInRow(bound)
      const name = isInRow(bound) ? bound.heading.join(' > ') : bound
      const other = isOwn ? value : job.values.find((one) => one.name === bound)
      const found = isOwn
        ? limits?.[side]
        : other && limitFor(line, all.get(name) ?? [], value, other)
      const steps = stepsBetween(other?.unit ?? '1', unit)
      // A limit of this row has no line that could say what is open about it.
      if (isOwn && found && found.state !== 'yes') {
        isOpen = true
        notes.push(...found.notes.map((note) => `The limit ${quoted(name)}: ${note}`))
      }
      if (
        !found ||
        found.value === undefined ||
        found.unit !== other?.unit ||
        steps === undefined
      ) {
        notes.push(
          found
            ? `Check the number and unit of ${quoted(name)} before comparing.`
            : isOwn
              ? `No single limit under ${quoted(name)} was found in this row. Look at the page.`
              : `No single limit named ${quoted(name)} matches this row. Check the row and column names.`,
        )
        isSure = false
        isKnown = false
        if (!found || found.state === 'yes') isOpen = true
        continue
      }
      computed ||= calculated(found)
      limit = moved(found.value, steps)
      if (outOfRange(limit)) {
        notes.push(rangeNote)
        isSure = false
        isKnown = false
        isOpen = true
      }
      if (found.state !== 'yes') {
        notes.push(`Not compared, because ${quoted(name)} is not certain.`)
        isSure = false
      }
    }
    bounds[side] = limit
    const reading = line.value
    if (
      computed &&
      typeof reading === 'number' &&
      typeof limit === 'number' &&
      !(Number.isInteger(reading) && Number.isInteger(limit)) &&
      Math.abs(reading - limit) <= 2 * Number.EPSILON * Math.max(Math.abs(reading), Math.abs(limit))
    )
      continue
    const order = compareNumbers(reading, limit)
    if (order === undefined) {
      if (line.state === 'yes')
        notes.push('Check the digits of the reading and limit before comparing.')
      isKnown = false
      isSure = false
      isOpen = true
    } else if (side === 'min' ? order < 0 : order > 0) isWithin = false
  }
  if (isSure) return { ...line, ...bounds, within: isWithin ? ('yes' as const) : ('no' as const) }
  return {
    ...line,
    ...bounds,
    state: isOpen && line.state === 'yes' ? ('look' as const) : line.state,
    notes: [
      ...line.notes,
      ...notes,
      ...(isKnown && !isWithin
        ? ['If these numbers are right, the value is outside its limit.']
        : []),
    ],
  }
}

/** Timers run only between two tasks, and the clock of a file is one. */
const pause = () => new Promise<void>((done) => setTimeout(done))

/** An error as a note. Messages of the system can name folders of this computer. */
export function reasonOf(error: unknown) {
  if (error instanceof ImageError) return error.message
  const code = error instanceof Error && 'code' in error ? ` (${error.code})` : ''
  const name = error instanceof Error ? error.name : 'unknown'
  return code ? `The file could not be read${code}.` : `The file could not be read: ${name}.`
}

const failed = (note: string): Draft => ({ state: 'failed', notes: [note], citations: [] })

/**
 * The whole question, so that a new option cannot share an answer by mistake. Of the limits, only
 * the headings in the row affect the reading. Other limits are compared later.
 */
function rowKey({ asks, unit, min, max }: CheckedValue) {
  const [ask] = asks
  if (asks.length !== 1 || ask?.each !== 'row') return
  return JSON.stringify([
    ask.options,
    unit,
    isInRow(min) ? min.heading : undefined,
    isInRow(max) ? max.heading : undefined,
  ])
}

/** Ask all questions of a job about one file, which is opened once. */
export async function answersOf(
  { name, host, companions }: Entry,
  job: CheckedJob,
  { limits, fonts, signal: outer, maxSeconds = defaultSeconds }: CollectOptions,
): Promise<FileAnswers> {
  if (!(maxSeconds >= 0 && maxSeconds <= mostSeconds))
    throw invalidInput(`Set "maxSeconds" to a number up to ${mostSeconds}.`)
  const clock = AbortSignal.timeout(1000 * maxSeconds)
  const signal = combineAbortSignals(clock, outer)
  const options: Reading = {
    signal,
    ...(limits ? { limits } : {}),
    ...(fonts ? { fonts } : {}),
  }
  const why = (error: unknown) => {
    outer?.throwIfAborted()
    checkHost(error)
    return clock.aborted
      ? `This file takes longer than ${maxSeconds} seconds. Give it more time, or split it.`
      : reasonOf(error)
  }
  /** One line for a file that has the same answer for all questions. */
  const whole = (
    note: string,
    facts = {},
    state: 'failed' | 'unclear' = 'failed',
  ): FileAnswers => ({
    file: name,
    ...facts,
    lines: [{ file: name, state, notes: [note], citations: [] }],
  })
  let opened: Opened
  let isEmpty = false
  try {
    const file = await openFile(host, options)
    const known: Known = file.pdf
      ? await openPaper(file, options, keptWords)
      : { identity: await identify(file, signal) }
    if (known.paper && job.values.every(({ asks }) => asks.every(({ question }) => question.named)))
      namesOnly.set(known.paper, {})
    opened = { file, known, options, ...(job.values.length > 1 ? { last: {} } : {}) }
  } catch (error) {
    return whole(why(error))
  }
  const { bytes, sha256 } = opened.known.identity
  if (!bytes) return whole('This file is empty. It has 0 bytes.', { bytes, sha256 })
  const all = new Map<string, readonly Draft[]>()
  // At most one key per job value. The lines already stay in all for comparisons.
  const rows = new Map<string, readonly Draft[]>()
  try {
    for (const value of job.values) {
      await pause()
      try {
        signal.throwIfAborted()
        const key = opened.last && typeof structuredClone === 'function' && rowKey(value)
        const known = key && rows.get(key)
        if (known) {
          // A picture has a function. Copy its bytes separately, including Node Buffers.
          all.set(
            value.name,
            known.map((line) => ({
              ...line,
              citations: structuredClone(line.citations),
              notes: [...line.notes],
              ...(line.picture ? { picture: copyPicture(line.picture) } : {}),
            })),
          )
          continue
        }
        const lines = await drafted(opened, value)
        all.set(value.name, lines)
        if (key) rows.set(key, lines)
      } catch (error) {
        all.set(value.name, [failed(why(error))])
      }
    }
    const found = [...all.values()].flat().filter(({ state }) => state !== 'failed')
    if (
      found.length &&
      found.every(({ state, citations }) => state === 'unclear' && !citations.length)
    ) {
      const { some, unread } = await wordsOf(opened)
      isEmpty = !some && !unread
    }
  } finally {
    opened.known.paper?.close()
    if (companions) for (const name of opened.file.beside) companions.add(name)
  }
  if (isEmpty) {
    const scan = whole(
      'No page of this file has stored words, so nothing can be found in it. Look at its pages.',
      { bytes, sha256 },
      'unclear',
    )
    const failures = job.values.flatMap((value) =>
      (all.get(value.name) ?? []).flatMap((line) =>
        line.state === 'failed' ? [{ file: name, name: value.name, ...line }] : [],
      ),
    )
    return { ...scan, lines: [...scan.lines, ...failures] }
  }
  const drafts = [...all.values()].flat()
  const [first] = drafts
  // One error for all questions is about the file.
  if (
    first?.state === 'failed' &&
    drafts.every(({ state, notes }) => state === 'failed' && notes[0] === first.notes[0])
  )
    return whole(first.notes[0] ?? '', { bytes, sha256 })
  return {
    file: name,
    bytes,
    sha256,
    lines: job.values.flatMap((value) =>
      (all.get(value.name) ?? []).map((line) => ({
        file: name,
        name: value.name,
        ...compared(value, line, all, job),
      })),
    ),
  }
}
