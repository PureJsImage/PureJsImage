import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { InspectionError, type Session, withInput } from '../inspect/inspect.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { ImageInput } from '../source.ts'
import type { ProgramStep } from './check.ts'
import { openChoice } from './choice.ts'
import { connect as pickOne } from './component/kernel.ts'
import type { Inside } from './definitions.ts'
import type { OtherOpen } from './other.ts'
import { connect as cutRegion } from './region/kernel.ts'
import {
  type Decoded,
  openContext,
  openSource,
  planeChoice,
  type Source,
  type SourceOptions,
} from './source.ts'
import { failureAt, type Step } from './step.ts'

/** What is needed to open an input again. A chain keeps this and never keeps a file open. */
export interface Input {
  resolve(options: SelectionOptions): Promise<{ input: ImageInput; options: InspectionOptions }>
  platform(): Promise<PreviewPlatform>
}

/** A file that a caller supplies. One `resolve` stands for one file, however often it is named. */
export interface FileInput {
  readonly resolve: Input['resolve']
  /** The file is open already, and the caller closes it. */
  readonly session?: Session
  /** How to open it, such as its name and companions. Limits and signals come from the run. */
  readonly select?: SourceOptions
}
/** Files by the name that `open.file` uses. */
export type Inputs = ReadonlyMap<string, FileInput>

/** The image that a program starts from. */
export interface Opening {
  readonly file: FileInput
  readonly select: SourceOptions
}

/** Fields that choose a position on an axis, and names of that axis in `at`. */
const shorthands = { channel: /^c(?:hannel)?$/iu, frame: /^(?:t|time|frame|page)$/iu } as const

/** Change only the fields that a program names. In `at`, only the axes that it names. */
function changed(select: SourceOptions, open: OtherOpen): SourceOptions {
  const { at = {}, channel, frame, ...rest } = select
  const kept = { channel, frame }
  const axes = new Map(Object.entries(at))
  for (const field of ['channel', 'frame'] as const) {
    const named = (axis: string) => shorthands[field].test(axis)
    if (Object.keys(open.at ?? {}).some(named)) kept[field] = undefined
    if (open[field] !== undefined)
      for (const axis of [...axes.keys()]) if (named(axis)) axes.delete(axis)
  }
  const all = { ...Object.fromEntries(axes), ...open.at }
  return {
    ...rest,
    ...(kept.channel === undefined ? {} : { channel: kept.channel }),
    ...(kept.frame === undefined ? {} : { frame: kept.frame }),
    ...open,
    ...(Object.keys(all).length ? { at: all } : {}),
  }
}

/**
 * What the steps of a second image start from. Fields that it does not name stay as they are. With
 * a file, nothing stays. The file `source` is the input of the whole run.
 */
export function openingOf(
  opening: Opening,
  { file: name, ...open }: OtherOpen = {},
  inputs: Inputs = new Map(),
  main = opening,
): Opening {
  if (name === undefined) return { file: opening.file, select: changed(opening.select, open) }
  const file = name === 'source' ? main.file : inputs.get(name)
  if (!file)
    throw invalidInput(
      `There is no input named "${name}". Supply the file in "inputs". ${inputs.size ? `Supplied: ${[...inputs.keys()].join(', ')}.` : 'Only "source", the input of the run, is known.'}`,
    )
  const { limits, signal } = opening.select
  return {
    file,
    select: {
      ...file.select,
      ...open,
      ...(limits ? { limits } : {}),
      ...(signal ? { signal } : {}),
    },
  }
}

const ids = new WeakMap<FileInput['resolve'], number>()
let known = 0
/** Numbers in place of files, so that a key never stands for two of them. */
function idOf({ resolve }: FileInput) {
  const id = ids.get(resolve) ?? ++known
  ids.set(resolve, id)
  return id
}
/** The text of an opening. A region is a step of its own, so it is left out. */
function keyOf({ file, select }: Opening) {
  const { region: _region, limits: _limits, signal: _signal, companions: _, ...rest } = select
  return `${idOf(file)} ${JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)))}`
}

export interface Request {
  readonly steps: readonly ProgramStep[]
  readonly inputs?: Inputs
  /** What this program reads, in place of the selection that all programs share. */
  readonly open?: SourceOptions
}

/** The opening of one program. */
export const firstOf = (main: Opening, { open }: Request): Opening =>
  open ? { file: main.file, select: { ...main.select, ...open } } : main

interface Needed {
  readonly opening: Opening
  readonly inside?: Inside
}

/** Every image that some programs start from, by its key. */
function neededBy(main: Opening, requests: readonly Request[]) {
  const needed = new Map<string, Needed>()
  if (!requests.length) needed.set(keyOf(main), { opening: main })
  for (const request of requests) {
    const opening = firstOf(main, request)
    needed.set(keyOf(opening), { opening })
  }
  const visit = (opening: Opening, { steps, inputs }: Request, inside?: Inside) => {
    for (const [index, { block, others = [] }] of steps.entries())
      for (const { id, image } of others) {
        if (typeof image === 'string') continue
        const place = { step: index + 1, block, parameter: id, ...(inside ? { inside } : {}) }
        let next: Opening
        try {
          next = openingOf(opening, image.open, inputs, main)
        } catch {
          // The program that names it reports this. The others run.
          continue
        }
        const key = keyOf(next)
        if (!needed.has(key)) needed.set(key, { opening: next, inside: place })
        visit(next, { steps: image.steps, ...(inputs ? { inputs } : {}) }, place)
      }
  }
  for (const request of requests) visit(firstOf(main, request), request)
  return needed
}

/** The open images of one run. */
export interface Sources {
  /** The first step of a program. `band` is the part of a turned photo that is in memory at once. */
  start(opening: Opening, band: number): Step
  /**
   * All of an image without its region, from the smallest level with enough pixels for a picture of
   * this size. Nothing when that is still a very large image.
   */
  overview(opening: Opening, side: number, band: number): Promise<Step | undefined>
  /** True when a smaller band needs less memory. */
  readonly turned: boolean
  /** Working memory for all images together, without the part that readers keep. */
  readonly workingBytes: number
  /** The part that readers keep. */
  readonly readerBytes: number
  /** What was decoded since the start. Omitted when a reader does not say how a file is stored. */
  decoded(): Decoded | undefined
  /** Bytes read after the headers. */
  bytesRead(): number
}

/** Pixels of a level that are read only to show where a region lies. */
const mostOverview = 64_000_000

/** Open the files one inside the other. One that fails is kept as its error. */
async function withSessions<T>(
  files: readonly (readonly [key: string, opening: Opening])[],
  sessions: Map<string, Session | { readonly error: unknown }>,
  work: () => Promise<T>,
): Promise<T> {
  const [first, ...rest] = files
  if (!first) return work()
  const [key, { file, select }] = first
  if (file.session) {
    sessions.set(key, file.session)
    return withSessions(rest, sessions, work)
  }
  let open = false
  try {
    const input = await file.resolve(planeChoice(select).select)
    return await withInput(input.input, input.options, (session) => {
      open = true
      sessions.set(key, session)
      return withSessions(rest, sessions, work)
    })
  } catch (error) {
    // The first file is the input of every program.
    if (open || !sessions.size) throw error
    throwIfAborted(select.signal)
    sessions.set(key, { error })
    return withSessions(rest, sessions, work)
  }
}

/** Name the plane of the main image `source`. Other planes have their file and choice as a name. */
function namer(main: FileInput) {
  let first: string | undefined
  return (file: FileInput) => (plane: string) => {
    if (file.resolve !== main.resolve) return `source ${idOf(file)} ${plane}`
    first ??= plane
    return plane === first ? 'source' : `source ${plane}`
  }
}

/**
 * Open every file that some programs need, once and together. A second file that cannot be opened
 * fails only the programs that name it.
 */
export async function withSources<T>(
  main: Opening,
  requests: readonly Request[],
  platform: () => Promise<PreviewPlatform>,
  work: (sources: Sources, platform: PreviewPlatform) => Promise<T>,
): Promise<T> {
  const needed = neededBy(main, requests)
  const sessionKey = ({ file, select }: Opening) => `${idOf(file)} ${select.reader ?? ''}`
  const files = new Map<string, Opening>()
  for (const { opening } of needed.values()) {
    const key = sessionKey(opening)
    if (!files.has(key)) files.set(key, opening)
  }
  const sessions = new Map<string, Session | { readonly error: unknown }>()
  return withSessions([...files], sessions, async () => {
    const loaded = await platform()
    const opened = new Map<string, Source | { readonly error: unknown }>()
    // Two choices can name the same plane. They share one decoder.
    const byPixels = new Map<string, Source>()
    const nameOf = namer(main.file)
    const { signal } = main.select
    try {
      for (const [key, { opening, inside }] of needed) {
        const { file, select } = opening
        try {
          const session = sessions.get(sessionKey(opening))
          if (!session || 'error' in session) throw session?.error
          const source = await openSource(session, select, {
            platform: loaded,
            file: idOf(file),
            keyOf: nameOf(file),
            count: needed.size,
            ...(inside ? { inside } : {}),
          })
          const { image, planes } = source.step(1)
          const pixels = `${image.key} ${planes?.axis ?? ''}`
          const known = byPixels.get(pixels)
          if (known) await source.close()
          else byPixels.set(pixels, source)
          opened.set(key, known ?? source)
        } catch (error) {
          throwIfAborted(signal)
          if (!inside) {
            const session = sessions.get(sessionKey(opening))
            const choice =
              session && !('error' in session) ? await openChoice(session, select) : undefined
            throw (
              choice ?? (error instanceof InspectionError ? error : failureAt(openContext(), error))
            )
          }
          const failure = failureAt(openContext(inside), error)
          opened.set(key, { error: failure })
        }
      }
      const sources = [...byPixels.values()]
      const counts = new Set(sources.map((source) => source.counts))
      const total = (name: keyof Decoded) =>
        [...counts].reduce((sum, item) => sum + (item?.[name] ?? 0), 0)
      const before = { tiles: total('tiles'), starts: total('starts') }
      const sessionsOpen = [...sessions.values()].flatMap((item) => ('error' in item ? [] : [item]))
      const [first] = sessionsOpen
      const get = (opening: Opening) => {
        const source = opened.get(keyOf(opening))
        if (!source) throw invalidInput('There is no source')
        if ('error' in source) throw source.error
        return source
      }
      const overviews = new Map<string, Promise<Step | undefined>>()
      async function overview({ file, select }: Opening, side: number, band: number) {
        const { region: _region, ...whole } = select
        const source = get({ file, select: whole })
        const { image, planes } = source.step(band)
        const level = source.levelFor?.(side)
        let step: Step | undefined = source.step(band)
        const session = sessions.get(sessionKey({ file, select }))
        if (planes || !session || 'error' in session) return
        if (level !== undefined && level !== (select.level ?? 0)) {
          const smaller = await openSource(
            session,
            { ...whole, level },
            { platform: loaded, file: idOf(file), keyOf: nameOf(file), count: needed.size },
          )
          byPixels.set(`${image.key} level ${level}`, smaller)
          step = smaller.step(band)
        }
        const { width, height } = step.image
        return width * height > mostOverview ? undefined : step
      }
      const readerBytes = sources.reduce((sum, source) => sum + source.readerBytes, 0)
      return await work(
        {
          turned: sources.some(({ turned }) => turned),
          workingBytes: (first?.inspection.limits.maxWorkingBytes ?? 0) - readerBytes,
          readerBytes,
          overview(opening, side, band) {
            const key = `${keyOf(opening)} ${side} ${band}`
            const made = overviews.get(key) ?? overview(opening, side, band)
            overviews.set(key, made)
            return made
          },
          bytesRead: () => sessionsOpen.reduce((sum, { meter }) => sum + meter.snapshot().bytes, 0),
          decoded: () =>
            counts.has(undefined)
              ? undefined
              : { tiles: total('tiles') - before.tiles, starts: total('starts') - before.starts },
          start(opening, band) {
            const step = get(opening).step(band)
            const { region, component } = opening.select
            if (!region && component === undefined) return step
            const cut = (whole: Step) => {
              const context = openContext()
              const one =
                component === undefined ? whole : pickOne(whole, { index: component }, context)
              if (!region) return one
              const { x, y, width, height } = region
              return cutRegion(one, { x, y, width, height }, context)
            }
            const { planes } = step
            return {
              ...cut(step),
              ...(planes ? { planes: { ...planes, steps: planes.steps.map(cut) } } : {}),
            }
          },
        },
        loaded,
      )
    } finally {
      for (const source of byPixels.values()) await source.close()
    }
  })
}
