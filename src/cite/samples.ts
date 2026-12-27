import { createEntry } from '../blocks/entry.ts'
import { unpackInteger } from '../blocks/shared/packed.ts'
import { short } from '../blocks/shared/words.ts'
import type { TableRow } from '../blocks/table.ts'
import { invalidInput } from '../errors.ts'
import type { CropOptions } from '../pipeline.ts'
import type { Program } from '../programs/types.ts'
import { type NumericArray, nativeLittleEndian } from '../scientific/numeric-tile.ts'
import type { ImageSource } from '../source.ts'
import { IncrementalSha256 } from '../source-identity.ts'
import type { Point } from '../view/positions.ts'
import type { OpenedFile } from './host.ts'
import { checkedProgram } from './recipe.ts'
import type {
  CitedSample,
  CitedStatistic,
  CitedTable,
  PictureChoice,
  PictureOptions,
} from './types.ts'

/** Samples that are held at once to hash them, at most 32 MiB. A larger part gets no hash. */
const mostHashed = 2 ** 22

/** What a calculation gives, or why it gives no number. */
export type Found<T> = { readonly value: T } | { readonly why: string }

type Reading = Pick<PictureOptions, 'limits' | 'signal'>

const entryOf = ({ host }: OpenedFile) =>
  createEntry<ImageSource>(
    (_source, options) => host.resolve(options),
    host.platform,
    () => import('../blocks/host.ts'),
  )
const readingOf = ({ limits, signal }: Reading) => ({
  ...(limits ? { limits } : {}),
  ...(signal ? { signal } : {}),
})

function littleEndian(data: NumericArray) {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  const size = data.BYTES_PER_ELEMENT
  if (nativeLittleEndian || size === 1) return bytes
  const swapped = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i += size)
    for (let k = 0; k < size; k++) swapped[i + k] = bytes[i + size - 1 - k] ?? 0
  return swapped
}

/** Read one part with its statistics. Both come from one pass over the file. */
async function measured(
  file: OpenedFile,
  choice: PictureChoice,
  region: CropOptions,
  options: Reading,
) {
  const image = entryOf(file).openImage(file.source, { ...choice, ...readingOf(options) })
  const small = region.width * region.height <= mostHashed
  const part = image.region(region)
  // One pixel is enough to learn what the samples are.
  const seen = small ? part : image.region({ ...region, width: 1, height: 1 })
  const [{ components, data }, table] = await Promise.all([
    seen.pixels(),
    part.statistics().table(),
  ])
  const [component, ...more] = components
  if (!component || more.length)
    throw invalidInput(
      `Each pixel here has ${components.length} numbers. Set "component" to choose one: ${components.map(({ id }, i) => `${i} (${id})`).join(', ')}.`,
    )
  return { component, data, small, row: table.printedRow(0), report: table.report }
}

const none = (region: CropOptions, what: string) => ({
  why:
    region.width * region.height === 1
      ? `The file has no number for the pixel at ${region.x}, ${region.y}. The sample is marked as missing.`
      : `All ${region.width * region.height} samples of this part are marked as missing, so it has no ${what}.`,
})

/** The number that a file stores for one pixel, and the value that it stands for. */
export async function sampleAt(
  file: OpenedFile,
  choice: PictureChoice,
  { x, y }: Point,
  options: Reading,
): Promise<Found<CitedSample>> {
  const region = { x, y, width: 1, height: 1 }
  const { component, data, row } = await measured(
    file,
    { ...choice, stored: true },
    region,
    options,
  )
  const [sample] = data
  if (sample === undefined || !row.finiteCount) return none(region, 'number')
  const stored =
    typeof sample === 'bigint' && !Number.isSafeInteger(Number(sample))
      ? `${sample}`
      : Number(sample)
  const { conversion } = component
  const rule = choice.stored ? undefined : conversion
  const unit = component.unit ?? rule?.unit
  const scaled = rule
    ? typeof sample === 'bigint'
      ? unpackInteger(rule.scale, rule.offset)(sample)
      : sample * rule.scale + rule.offset
    : stored
  const value =
    typeof scaled === 'bigint'
      ? Number.isSafeInteger(Number(scaled))
        ? Number(scaled)
        : String(scaled)
      : scaled
  if (typeof value === 'number' && !Number.isFinite(value))
    throw invalidInput(
      'The unpacked value exceeds float64. Set stored to true for the original integers.',
    )
  return {
    value: {
      kind: 'sample',
      value,
      ...(unit ? { unit } : {}),
      ...(rule ? { stored } : {}),
    },
  }
}

const precisionNotes = (report: string) =>
  report.split('\n').filter((line) => line.includes('calculates in float64'))

const statistics = { mean: 'mean', minimum: 'min', maximum: 'max' } as const

/** One number for all samples of a part, as `run` gives it with the block `statistics`. */
export async function statisticOf(
  file: OpenedFile,
  choice: PictureChoice,
  kind: CitedStatistic['kind'],
  region: CropOptions,
  options: Reading,
): Promise<Found<CitedStatistic> & { readonly notes: readonly string[] }> {
  const { component, data, small, row, report } = await measured(file, choice, region, options)
  const valid = Number(row.finiteCount),
    missing = Number(row.invalidCount),
    raw = row[statistics[kind]]
  if (!valid || raw === undefined) return { ...none(region, kind), notes: [] }
  const { unit } = component
  const value = raw
  if (typeof value === 'number' && !Number.isFinite(value))
    throw invalidInput('The result exceeds float64. Rescale the samples before measuring.')
  const notes = precisionNotes(report).filter(
    (line) =>
      !line.startsWith('The numeric table') || (kind === 'mean' && typeof value === 'number'),
  )
  let sha256: string | undefined
  if (small) {
    const hash = file.platform.sha256?.() ?? new IncrementalSha256()
    hash.update(littleEndian(data))
    sha256 = hash.digest()
  }
  return {
    notes,
    value: {
      kind,
      value,
      ...(unit ? { unit } : {}),
      samples: { valid, missing, ...(sha256 ? { sha256 } : {}) },
    },
  }
}

const listed = (names: readonly string[]) => names.join(', ')

type Asked = Pick<CitedTable, 'program' | 'object' | 'column'>

async function runProgram(
  file: OpenedFile,
  choice: PictureChoice,
  program: Program,
  options: Reading,
) {
  // A citation comes from anywhere, so its program is checked before it runs.
  const { open, ...recipe } = checkedProgram({ ...program })
  return entryOf(file)
    .run(file.source, { ...recipe, open: { ...open, ...choice } }, readingOf(options))
    .table()
}

/** The last table of a file that is open, so that several numbers of it need one run. */
const tables = new WeakMap<
  OpenedFile,
  { readonly key: string; readonly table: ReturnType<typeof runProgram> }
>()
function tableOf(file: OpenedFile, choice: PictureChoice, { program }: Asked, options: Reading) {
  const key = JSON.stringify([program, choice])
  const known = tables.get(file)
  if (known?.key === key) return known.table
  const table = runProgram(file, choice, program, options)
  tables.set(file, { key, table })
  return table
}

/** The `label` of each object in the table of a program. */
export async function objectsOf(
  file: OpenedFile,
  choice: PictureChoice,
  asked: Asked,
  options: Reading,
): Promise<readonly number[]> {
  const table = await tableOf(file, choice, asked, options)
  if (!table.columns.some(({ name }) => name === 'label'))
    throw invalidInput('The table of this program has no "label", so it has no objects.')
  const labels = table.column('label')
  if (!labels.every(Number.isSafeInteger))
    throw invalidInput(
      'A label exceeds the safe integer range. Read the labels as text in the JSON table.',
    )
  return [...labels]
}

/** A number from the table of a program, with the place that its row describes. */
export async function tableNumber(
  file: OpenedFile,
  choice: PictureChoice,
  asked: Asked,
  options: Reading,
): Promise<
  Found<CitedTable> & { readonly region?: CropOptions; readonly notes: readonly string[] }
> {
  const { object, column } = asked
  const table = await tableOf(file, choice, asked, options)
  const { rowCount: rows, columns, report, exact } = table
  // The report has the line that a reader must look at, such as objects that the edge cuts.
  const notes = [
    ...precisionNotes(report),
    ...(exact || precisionNotes(report).length
      ? []
      : ['The table has estimates. Check its report before using the numbers.']),
    ...report.split('\n').flatMap((line) => (line.startsWith('CHECK ') ? [line.slice(6)] : [])),
  ]
  const names = columns.map(({ name }) => name)
  const saved = savedProgram(table.program)
  const found = (value: number | string, row?: TableRow, unit?: string) => ({
    value: {
      kind: 'table' as const,
      value,
      ...(unit ? { unit } : {}),
      ...(column === undefined ? {} : { column }),
      ...(object === undefined ? {} : { object }),
      rows,
      program: saved,
    },
    notes,
    ...(row ? { region: { x: row.x, y: row.y, width: row.width, height: row.height } } : {}),
  })
  if (column === undefined) {
    if (object !== undefined)
      throw invalidInput(`Set "column" to what to cite of object ${object}: ${listed(names)}.`)
    if (!names.includes('label'))
      throw invalidInput(`Set "column" to one of the columns of this table: ${listed(names)}.`)
    return found(rows)
  }
  const { unit } = columns.find(({ name }) => name === column) ?? {}
  const values = table.column(column)
  const labels = names.includes('label') ? table.column('label') : undefined
  if (labels ? object === undefined : rows !== 1 || object !== undefined)
    throw invalidInput(
      labels
        ? `This table has ${rows} rows. Set "object" to the "label" of one, or leave out "column" to cite the number of rows.`
        : `This table has ${rows} row${rows === 1 ? '' : 's'} without a "label", so "object" cannot choose one.`,
    )
  if (labels && object !== undefined && !Number.isSafeInteger(object))
    throw invalidInput('Choose a safe integer label. Read larger labels as text in the JSON table.')
  const index = labels && object !== undefined ? labels.indexOf(object) : 0
  if (index < 0) return { why: `The table has no object ${object}. It has ${rows} rows.`, notes }
  const value = values[index]
  if (value === undefined || !Number.isFinite(value))
    return { why: `"${column}" has no number in this row.`, notes }
  const row = table.row(index)
  return found(table.printedRow(index)[column] ?? value, row, unit)
}

/** The steps with the numbers that were found. What they open is in the citation itself. */
function savedProgram({ version, open = {}, steps }: Program) {
  const { kind, reader, level, region } = open
  const own = {
    ...(kind && kind !== 'color' ? { kind } : {}),
    ...(reader ? { reader } : {}),
    ...(level === undefined ? {} : { level }),
    ...(region ? { region } : {}),
  }
  return checkedProgram({
    version,
    ...(Object.keys(own).length ? { open: own } : {}),
    steps,
  })
}

/** "35.2488 counts", for a sentence. The citation has all digits. The whole part never changes. */
export function said({ value, unit }: { readonly value: number | string; readonly unit?: string }) {
  const number = typeof value === 'number' && Math.abs(value) < 1e5 ? short(value) : String(value)
  // A ratio has no unit that a sentence needs.
  return unit === undefined || unit === '1' || unit === 'ratio' ? number : `${number} ${unit}`
}
