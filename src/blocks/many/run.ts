import { throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded } from '../../errors.ts'
import { checkHost, isFile, isUrl } from '../../host-globals.ts'
import { axisKey } from '../../inspect/describe.ts'
import { InspectionError, type Session, withInput } from '../../inspect/inspect.ts'
import { inspectionLimits } from '../../inspect/limits.ts'
import { planeAxes, type SelectionOptions, selectedDataset } from '../../inspect/selection.ts'
import { normalizeOperationJsonObject } from '../../json-value.ts'
import { chosenPicture, type PictureAddress, splitPicture } from '../../picture.ts'
import { label } from '../../picture-label.ts'
import type { Program } from '../../programs/types.ts'
import { resolveScientificAxisAtResolutionLevel } from '../../scientific/dataset.ts'
import {
  type Chain,
  chainState,
  customBlocks,
  defined,
  isChain,
  type Opening,
  programOf,
} from '../chain.ts'
import { checkProgram } from '../check.ts'
import { OpenChoiceError } from '../choice.ts'
import { checkedOpen, type OpenOptions, type RunOptions } from '../entry.ts'
import { runTogether } from '../session.ts'
import { planeChoice, type SourceOptions, usesCodec } from '../source.ts'
import type { Input } from '../sources.ts'
import { Table } from '../table.ts'
import type { Folder } from './group.ts'
import { type ManyFailure, type ManySkipped, ManyTable, type Part } from './table.ts'

/**
 * A file, or one picture of a file, such as `{ file, page: 5 }`. Bytes have no name of their own, so
 * give them one.
 */
export type ManyInput<Source> = Picture<Source> | NamedPicture<Source>
type Picture<Source> = Source | URL | PictureAddress<Source | URL>
interface NamedPicture<Source> {
  readonly name: string
  readonly input: Picture<Source>
}

export interface ManyOptions<Source> extends Omit<RunOptions<Source>, 'name'> {
  /**
   * Run once for each position on this axis, such as `z`, `time` or `frame`. `inspect` lists the
   * axes of a file.
   */
  readonly each?: string
}

/** A file under the name that the table shows. */
export interface ManyFile {
  readonly file: string
  readonly resolve: Input['resolve']
  /** Nothing says that this file of a folder is an image. It is left out when it does not open. */
  readonly other?: boolean
  /** The choices of a picture address. They take the place of those in the program. */
  readonly open?: object
}

/** What differs between Node.js and browsers. */
export interface ManyPlatform<Source> {
  readonly run: (
    input: Source | URL,
    program: Program,
    options: RunOptions<Source | URL>,
  ) => Opening
  readonly resolve: (input: Source | URL, options: SelectionOptions) => ReturnType<Input['resolve']>
  readonly platform: Input['platform']
  /** The images of a folder, or nothing when the input is no folder. */
  readonly folder?: (input: Source | URL, options: SelectionOptions) => Promise<Folder | undefined>
}

const isNamed = <Source>(value: ManyInput<Source>): value is NamedPicture<Source> =>
  typeof value === 'object' && value !== null && 'input' in value && 'name' in value

/** The file and the choices of one input, under the name that the table shows. */
function pictureOf<Source>(item: ManyInput<Source>, index: number) {
  const given = isNamed(item) ? item.input : item
  const { file: source, options } = splitPicture<Source | URL, OpenOptions>(given, {})
  const choice = checkedOpen(options)
  const name = isNamed(item) ? item.name : undefined
  return {
    source,
    name,
    file: name ?? label({ ...choice, file: nameOf(source, index) }),
    ...(Object.keys(choice).length ? { open: chosenPicture(choice) } : {}),
  }
}

/** A `File` list of a form, or an array. Bytes and text are one input. */
const isList = <Source>(
  value: ManyInput<Source> | Iterable<ManyInput<Source>>,
): value is Iterable<ManyInput<Source>> =>
  typeof value === 'object' &&
  value !== null &&
  Symbol.iterator in value &&
  !ArrayBuffer.isView(value)

/** The path that a browser gives to a file when a person chooses a whole folder. */
const folderPath = (value: unknown) =>
  isFile(value) && 'webkitRelativePath' in value ? String(value.webkitRelativePath) : ''

function nameOf(value: unknown, index: number): string {
  if (typeof value === 'string') return value
  // The query of a URL can hold a key.
  if (isUrl(value)) return `${value.origin}${value.pathname}`
  if (isFile(value)) return folderPath(value) || value.name
  return `image ${index + 1}`
}

/** Two files can have the same name in different folders. */
function apart(files: readonly ManyFile[]): readonly ManyFile[] {
  const reserved = new Set(files.map(({ file }) => file))
  const seen = new Map<string, number>()
  return files.map((item) => {
    const { file } = item
    let times = (seen.get(file) ?? 0) + 1
    while (times > 1 && reserved.has(`${file} (${times})`)) times++
    seen.set(file, times)
    return times > 1 ? { ...item, file: `${file} (${times})` } : item
  })
}

const isFrame = (session: Session, select: SelectionOptions, each: string) =>
  each === 'frame' && usesCodec(session, select) !== undefined

interface Axis {
  readonly length: number
  /** What opens one position. It takes the place of the position in the program. */
  readonly open: (position: number) => object
}

/** The axis that `each` names in one file. */
async function axisOf(session: Session, select: SourceOptions, each: string): Promise<Axis> {
  const { select: plane } = planeChoice(select)
  if (isFrame(session, plane, each))
    return {
      length: usesCodec(session, plane)?.metadata.frames ?? 1,
      open: (frame) => ({ frame }),
    }
  const { region: _region, kind: _kind, ...choice } = plane
  const dataset = await selectedDataset(session, choice)
  const { descriptor } = dataset
  const display = planeAxes(session, descriptor, choice)
  const others = descriptor.axes.flatMap((axis, index) =>
    display.includes(axis.id) ? [] : [{ ...axis, key: axisKey(axis, index) }],
  )
  const axis = others.find(({ key }) => key === each)
  if (!axis)
    throw invalidInput(
      `This image has no axis "${each}" to go along. ${others.length ? `It has ${others.map(({ key }) => key).join(', ')}.` : 'It is a single plane.'}`,
    )
  const { id, kind } = axis
  // The other ways to say a position on the same axis.
  const other =
    kind === 'channel' || kind === 'spectral'
      ? { channel: undefined }
      : kind === 'time' || id === 'frame' || id === 'page'
        ? { frame: undefined }
        : {}
  return {
    length: resolveScientificAxisAtResolutionLevel(descriptor, id, choice.level ?? 0).length,
    open: (position) => ({ ...other, at: { ...select.at, [each]: position } }),
  }
}

function failureOf(error: unknown, program: Program): Omit<ManyFailure, 'file'> {
  const suggested = error instanceof OpenChoiceError ? error.within(program).suggested : undefined
  return {
    code: error instanceof ImageError ? error.code : 'READ_FAILED',
    message: error instanceof Error ? error.message : String(error),
    ...(suggested ? { suggested } : {}),
  }
}

/**
 * Numbers in another unit would be wrong in the same column. The unit that most results share stays,
 * and the others are listed as failed.
 */
function sameUnits(made: readonly (Part | ManyFailure)[]) {
  const uses = new Map<string, Map<string | undefined, number>>()
  for (const part of made) {
    if (!('table' in part)) continue
    for (const { name, unit } of part.table.columns) {
      let units = uses.get(name)
      if (!units) {
        units = new Map()
        uses.set(name, units)
      }
      units.set(unit, (units.get(unit) ?? 0) + 1)
    }
  }
  const common = new Map<string, string | undefined>()
  for (const [name, units] of uses) {
    // Map keeps the first file's unit first, so a tie leaves it in place.
    let most = 0
    for (const [unit, count] of units) {
      if (count <= most) continue
      common.set(name, unit)
      most = count
    }
  }
  const parts: Part[] = []
  const failed: ManyFailure[] = []
  for (const part of made) {
    if (!('table' in part)) {
      failed.push(part)
      continue
    }
    const { file, position, table } = part
    const other = table.columns.find(({ name, unit }) => unit !== common.get(name))
    if (!other) parts.push(part)
    else
      failed.push({
        file,
        ...(position === undefined ? {} : { position }),
        code: 'OTHER_UNIT',
        message: `The column "${other.name}" is in ${other.unit ?? 'no unit'} here, and in ${common.get(other.name) ?? 'no unit'} in the table. Run these files on their own.`,
      })
  }
  return { parts, failed }
}

const bytesOf = ({ columns, rowCount }: Table) => 8 * (columns.length + 2) * rowCount

/** Files are read one after another, and only their tables stay in memory. */
export async function runMany<Source>(
  { run, resolve, platform, folder }: ManyPlatform<Source>,
  input: ManyInput<Source> | Iterable<ManyInput<Source>>,
  given: Program | Chain,
  { each, ...options }: ManyOptions<Source | URL> = {},
): Promise<ManyTable> {
  if (each !== undefined && (typeof each !== 'string' || !each))
    throw invalidInput('Set "each" to the name of an axis, such as "z".')
  const list = isList(input) ? [...input] : [input]
  const pictures = list.map(pictureOf<Source>)
  const [first] = pictures
  if (first === undefined) throw invalidInput('Pass at least one file.')

  // One check for programs and chains. The first file is not opened here.
  const chain = chainState(given)
  const checked = chainState(
    run(first.source, isChain(given) ? given.toJSON() : given, {
      ...options,
      blocks: [...(chain?.blocks.values() ?? []), ...(options.blocks ?? [])],
    }),
  )
  if (!checked) throw invalidInput('Pass a program or a chain.')
  const inputs = new Map([...(chain?.inputs ?? []), ...(checked.inputs ?? [])])
  const steps = checkProgram(checked.steps, customBlocks(checked.blocks))
  if (!steps.some(({ definition }) => definition.table))
    throw invalidInput('One table needs a step that measures. Add objects or statistics.')
  const { select } = (await checked.host()).input
  const { signal } = select
  const selected = checked.open
  const program = programOf(selected, checked.steps)
  const plane = planeChoice(select).select

  const chosen = list.flatMap((item) => (isFile(item) && folderPath(item) ? [item] : []))
  const inside =
    chosen.length === list.length
      ? await (await import('./group.ts')).grouped(chosen, plane)
      : isList(input) || first.name !== undefined || first.open
        ? undefined
        : await folder?.(first.source, plane)
  const files = apart(
    inside?.files ??
      pictures.map(({ source, name, ...item }) => ({
        ...item,
        resolve: (options) => resolve(source, name === undefined ? options : { ...options, name }),
      })),
  )

  const limit = inspectionLimits(select.limits).maxWorkingBytes
  const made: (Part | ManyFailure)[] = [...(inside?.failed ?? [])]
  const skipped: ManySkipped[] = [...(inside?.skipped ?? [])]
  let measured = made.length
  let bytes = 0

  async function measure(
    session: Session,
    { file, resolve, open: choice }: ManyFile,
    open: object = {},
    position?: number,
  ) {
    const place = { file, ...(position === undefined ? {} : { position }) }
    // Each position has the reading limits of a run of its own.
    session.meter.beginExecution()
    const { answers } = await runTogether(
      { resolve, session, platform, select: { ...select, ...choice, ...open } },
      [{ steps, want: { kind: 'table' }, inputs }],
    )
    const [answer] = answers
    if (answer?.status !== 'fulfilled') throw answer?.reason
    const { value: table, exact, report, steps: used } = answer.value
    if (!(table instanceof Table)) throw invalidInput('This program gave no table')
    const { rowCount } = table
    const saved = programOf(
      normalizeOperationJsonObject(defined({ ...selected, ...choice, ...open })),
      used,
    )
    bytes += bytesOf(table)
    made.push({ ...place, rowCount, exact, report, table, program: saved })
  }

  const discover = await (await platform()).formats.discover()
  for (const item of files) {
    const { file } = item
    const fail = (error: unknown, position?: number) => {
      throwIfAborted(signal)
      checkHost(error)
      const place = { file, ...(position === undefined ? {} : { position }) }
      made.push({ ...place, ...failureOf(error, program) })
    }
    throwIfAborted(signal)
    try {
      const picture = { ...select, ...item.open }
      const source = await item.resolve(planeChoice(picture).select)
      const execute = async (session: Session) => {
        if (each === undefined) return measure(session, item)
        const { length, open } = await axisOf(session, picture, each)
        for (let position = 0; position < length; position++)
          try {
            await measure(session, item, open(position), position)
          } catch (error) {
            // What the file leaves open is the same at every position.
            if (error instanceof InspectionError || error instanceof OpenChoiceError) throw error
            fail(error, position)
          }
      }
      await withInput(source.input, source.options, execute, discover)
    } catch (error) {
      if (item.other && error instanceof InspectionError) {
        skipped.push({ file, reason: 'no-image' })
        continue
      }
      fail(error)
    }
    measured++
    if (bytes > limit)
      throw limitExceeded(
        `The table is larger than ${limit} bytes after "${file}". Run fewer files at once, or raise maxWorkingBytes in "limits".`,
      )
  }
  const named = each === undefined || isList(input) || inside !== undefined
  const { parts, failed } = sameUnits(made)
  return new ManyTable(parts, { failed, skipped, files: measured, named, each })
}
