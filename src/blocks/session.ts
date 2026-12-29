import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { Engine, refusalOf } from '../engine/engine.ts'
import { NoRoom } from '../engine/memory.ts'
import type { Plan, Work } from '../engine/plan.ts'
import type { EngineValue } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import { holdsPlanes } from '../programs/planes.ts'
import type { Change } from '../programs/types.ts'
import type { ProgramStep } from './check.ts'
import { checkFlat, connector, savedProgram } from './connect.ts'
import { factsOf } from './facts.ts'
import { reportOf } from './report.ts'
import type { FileRequest, WrittenFile } from './results/file.ts'
import type { Followed, LookPicture, LookRequest } from './results/look.ts'
import type { ModelNumbers } from './results/model.ts'
import type { ModelOptions } from './results/model-options.ts'
import type { LookOptions, Picture } from './results/picture.ts'
import type { PixelsResult } from './results/pixels.ts'
import { Finding } from './shared/findings.ts'
import { count } from './shared/words.ts'
import type { Decoded, SourceOptions } from './source.ts'
import {
  type FileInput,
  firstOf,
  type Input,
  type Inputs,
  type Opening,
  type Sources,
  withSources,
} from './sources.ts'
import { type Context, foundOnceRead, isExact, notesOf, type Step, Unmet } from './step.ts'
import type { Table } from './table.ts'

export type Want =
  | { readonly kind: 'table' }
  | { readonly kind: 'pixels' }
  | ({ readonly kind: 'model' } & ModelOptions)
  | ({ readonly kind: 'file' } & FileRequest)
  /** Painted, but not encoded yet. */
  | ({ readonly kind: 'picture' } & LookOptions)
  | ({ readonly kind: 'look' } & LookRequest)

/** One result of one program. */
export interface Wanted {
  readonly steps: readonly ProgramStep[]
  /** The files that second images name in `open.file`. */
  readonly inputs?: Inputs
  /** What this program reads, in place of the selection of the input. */
  readonly open?: SourceOptions
  readonly want: Want
  readonly signal?: AbortSignal
}

export interface Answer {
  readonly value: Table | PixelsResult | ModelNumbers | WrittenFile | Picture | LookPicture
  /** The steps with every automatic choice replaced by the number that was used. */
  readonly steps: readonly OperationJsonObject[]
  /** False when a smaller level was read, `resize` made the image smaller, or the file lost data. */
  readonly exact: boolean
  /** What was decided for the caller, as plain sentences. */
  readonly notes: readonly string[]
  /** The whole story as plain text, for a person or an agent. */
  readonly report: string
  /** What a file no longer carries, and `found`. */
  readonly changes: readonly Change[]
  /** What reading showed about the file. */
  readonly found: readonly Change[]
}

/** Requests that were answered from the same passes. */
export interface Run {
  /** Positions in the list of requests. */
  readonly requests: readonly number[]
  readonly plan: Plan
  /** What was really computed. Equal to `plan.work` when no request failed or was stopped. */
  readonly work: Work
  readonly complete: boolean
  readonly peakBytes: number
  /** About the side of the tiles that were kept. */
  readonly size: number
}

/** What a job cost, for `explain()` and for tests. */
export interface Cost {
  readonly runs: readonly Run[]
  /** Omitted when the reader does not say how the file is stored. */
  readonly decoded?: Decoded
  /** Bytes read from the input after its headers. */
  readonly bytesRead: number
}

export interface SessionOptions {
  readonly signal?: AbortSignal
  /** Side of the tiles that are kept. Results do not depend on it. For tests. */
  readonly size?: number
  /** An earlier read of the same opening took long, so the report says how to save the next one. */
  readonly again?: boolean
  /** Only plan the job. The headers are read and no pixels. There are no answers. */
  readonly dry?: boolean
  /** Called for each request as soon as it is finished. Then its memory belongs to the caller. */
  readonly answered?: (request: number, result: PromiseSettledResult<Answer>) => void
}

async function resultOf(
  { steps, want }: Wanted,
  step: Step,
  platform: Input['platform'],
  followed: Pick<Followed, 'trail' | 'overview'>,
): Promise<EngineValue<Answer['value']>> {
  const context: Context = {
    step: steps.length,
    block: steps.at(-1)?.block ?? 'open',
    images: new Map(),
  }
  if (want.kind === 'pixels') return (await import('./results/pixels.ts')).pixelsOf(context, step)
  if (want.kind === 'model')
    return (await import('./results/model.ts')).modelOf(context, step, want)
  if (want.kind === 'file') {
    const { kind: _kind, ...options } = want
    return (await import('./results/file.ts')).fileOf(context, step, options, await platform())
  }
  if (want.kind === 'look' && want.sheet) {
    if (!step.sheet)
      throw invalidInput('"sheet" shows the places of a comparison. Add compare({ with }) first.')
    return step.sheet(await platform())
  }
  if (want.kind === 'look')
    return (await import('./results/look.ts')).lookOf(
      context,
      { ...followed, steps },
      want,
      await platform(),
    )
  if (want.kind === 'picture')
    return (await import('./results/picture.ts')).pictureOf(context, step, want)
  if (step.table) return step.table
  throw invalidInput('table() needs a step that measures. Add objects or statistics.')
}

const untoldLine =
  'The working memory had no room to find out what each step gave. Raise maxWorkingBytes to see it.'
/** `compare` in the shell has its own name for it. */
const sheetLine = 'Use look({ sheet: true }) to check this by eye.'
const readAgain = 'Read again. Ask for results together to read once.'

const writtenLine = ({ mimeType, width, height, planes, size }: WrittenFile) =>
  `Wrote ${mimeType}, ${width} x ${height}, ${planes ? `${count(planes)} planes, ` : ''}${count(size)} bytes.`

function isAnswer(value: unknown): value is Answer['value'] {
  return typeof value === 'object' && value !== null && ('rowCount' in value || 'width' in value)
}

/** Side of the tiles to try, from fast to small. A smaller tile needs less memory at once. */
const sizes = [256, 128, 64]
/** Parts of a turned photo that are in memory at once. Each part decodes the file again. */
const bands = [1, 1 / 3, 1 / 8]

const pixelsOf = ({ work }: Plan) => Object.values(work.pixels).reduce((sum, n) => sum + n, 0)

/** Only larger results than expected fail in this way after a plan was accepted. */
function ranOut(error: unknown) {
  for (let cause = error; cause instanceof Error; cause = cause.cause)
    if (cause instanceof NoRoom) return true
  return false
}

/** What a run needs from an input. */
export interface RunInput extends Pick<Input, 'resolve' | 'platform'>, Pick<FileInput, 'session'> {
  readonly select: SourceOptions
}

/** Where the requests of one job read from. */
export interface Job {
  readonly sources: Sources
  readonly main: Opening
  readonly platform: Input['platform']
  /** The part of a turned photo that is in memory at once. */
  readonly band: number
  /** An earlier read of the same opening took long, so the report says how to save the next one. */
  readonly again?: boolean | undefined
  readonly signal?: AbortSignal | undefined
}

/** Connect the steps of a request, and find what the engine has to make for it. */
export async function prepare(
  request: Wanted,
  connect: ReturnType<typeof connector>,
  { sources, main, platform, band, signal }: Job,
) {
  const trail: Step[] = []
  const { want } = request
  let output: Context['resizeFor']
  if (want.kind === 'picture' || want.kind === 'file') {
    if (want.palette && want.palette !== 'grayscale') output = 'palette'
    else if (
      want.kind === 'picture'
        ? want.deep
        : want.format === 'png' || (want.accept?.length === 1 && want.accept[0] === 'png')
    )
      output = 'deep'
  }
  const step = await connect(request, (made) => trail.push(made), output)
  if (want.kind !== 'file' || !holdsPlanes(want)) checkFlat(step)
  const held =
    want.kind === 'file' && want.sink
      ? (await import('./results/once.ts')).heldSink(request, want.sink)
      : undefined
  const wanted = held ? { ...request, want: { ...want, sink: held.sink } } : request
  const result = await resultOf(wanted, step, platform, {
    trail,
    overview: (side) => sources.overview(firstOf(main, request), side, band),
  })
  const values = [result, ...step.automatic.map(({ value }) => value), ...(step.checks ?? [])]
  const lifetime = combineAbortSignals(signal, request.signal)
  const partly = want.kind === 'look' && want.region !== undefined
  const facts = factsOf(trail, request.steps, partly ? values : undefined)
  return {
    ...{ step, trail, values, facts },
    ...(lifetime ? { signal: lifetime } : {}),
    ...(held ? { held } : {}),
  }
}
type Prepared = Awaited<ReturnType<typeof prepare>>

/** The answer, from what the engine made: the values of the request and then its facts. */
export function answerOf(
  request: Pick<Wanted, 'steps' | 'open'> & Partial<Pick<Wanted, 'want'>>,
  {
    step,
    trail,
    facts,
    untold,
  }: Pick<Prepared, 'step' | 'trail' | 'facts'> & {
    /** The facts had no room, so the report says that they are missing. */
    readonly untold?: boolean
  },
  [value, ...numbers]: readonly unknown[],
  { sources, main, band, again }: Job,
): Answer {
  if (!isAnswer(value)) throw invalidInput('The program gave no result')
  const { steps, want } = request
  const compared = step.sheet && step.sheet !== trail.at(-2)?.sheet
  const used = savedProgram(steps, step, numbers)
  const findings = new Map<number, Finding[]>()
  for (const [at, fact] of facts.entries()) {
    const finding = numbers[numbers.length - facts.length + at]
    if (!(finding instanceof Finding)) continue
    findings.set(fact.step, [...(findings.get(fact.step) ?? []), finding])
  }
  // Written here, because the helper for it would load the wording of convert.
  const found = foundOnceRead(step).map(
    (message): Change => ({ code: 'SOURCE_SHORTENED', message }),
  )
  const changes = [
    ...('changes' in value && ('output' in value || 'layout' in value) ? value.changes : []),
    ...found,
  ]
  const { file, select } = firstOf(main, request)
  const { region: _region, ...whole } = select
  const told = {
    ...{ trail, steps, used, findings },
    input: sources.start({ file, select: whole }, band),
  }
  const unmet = numbers.find((made) => made instanceof Unmet)
  if (unmet) throw unmet.failure(reportOf({ ...told, more: [] }))
  const notes = notesOf(step.notes)
  const precision = step.notes.some((note) => typeof note === 'function' && note() !== undefined)
  const warning = 'rowCount' in value ? value.precisionNotes() : []
  const reduced =
    (step.stored === 'int64' || step.stored === 'uint64') &&
    changes.some(({ code }) => code === 'PRECISION_REDUCED' || code === 'VALUES_TO_COLORS')
  const report = reportOf({
    ...told,
    more: [
      ...warning,
      ...('output' in value ? [writtenLine(value)] : []),
      ...changes.map(({ message }) => message),
      ...(untold ? [untoldLine] : []),
      ...(compared && !(want?.kind === 'look' && want.sheet) ? [sheetLine] : []),
      ...(again ? [readAgain] : []),
    ],
  })
  return {
    value,
    steps: used,
    exact: isExact(step) && !found.length && !precision && !warning.length && !reduced,
    notes: [...notes, ...warning],
    report,
    changes,
    found,
  }
}

/**
 * Answer several requests about one input with as few passes as possible. The input is opened once
 * and closed at the end, and nothing stays in memory. One request that fails does not disturb the
 * others. A request that fits alone is always answered: when all together need too much memory,
 * smaller groups run one after another.
 */
export async function runTogether(
  { select, resolve, session, platform }: RunInput,
  requests: readonly Wanted[],
  { signal, size: fixed, again, dry, answered }: SessionOptions = {},
): Promise<{ readonly answers: PromiseSettledResult<Answer>[]; readonly cost: Cost }> {
  const lifetime = combineAbortSignals(select.signal, signal)
  const options = { ...select, ...(lifetime ? { signal: lifetime } : {}) }
  throwIfAborted(lifetime)
  const main = { file: { resolve, ...(session ? { session } : {}) }, select: options }
  return withSources(main, requests, platform, async (sources) => {
    try {
      // Without a request, this only checks that the input opens and that its region is inside.
      if (!requests.length) await connector(sources, main)({ steps: [] })
      const limit = sources.workingBytes
      const jobOf = (band: number): Job => ({
        sources,
        main,
        platform,
        band,
        again,
        signal: lifetime,
      })
      const build = (band: number) => {
        const connect = connector(sources, main, { band })
        return Promise.allSettled(requests.map((request) => prepare(request, connect, jobOf(band))))
      }
      const ways = (sources.turned ? bands : [1]).flatMap((band) => {
        let made: ReturnType<typeof build> | undefined
        const built = () => {
          made ??= build(band)
          return made
        }
        return (fixed ? [fixed] : sizes).map((size) => ({ band, size, built }))
      })
      type Way = (typeof ways)[number]

      /** `told` is false when there is no room for the facts of the report. */
      const attempt = async (group: readonly number[], way: Way, told: boolean, after?: Work) => {
        const built = await way.built()
        const programs = group.flatMap((i) => {
          const item = built[i]
          if (item?.status !== 'fulfilled') return []
          const { values, facts, ...program } = item.value
          const used = told ? facts : []
          return [
            {
              ...program,
              facts: used,
              untold: used.length < facts.length,
              values: [...values, ...used.map(({ value }) => value)],
            },
          ]
        })
        const engine = new Engine(limit, { size: way.size, ...(after ? { after } : {}) })
        return { group, way, programs, engine, plan: engine.plan(programs) }
      }
      /** Take the way with the least work. Every way gives the same results. */
      const cheapest = async (
        group: readonly number[],
        told: boolean,
        after?: Work,
        without?: ReadonlySet<Way>,
      ) => {
        let best: Awaited<ReturnType<typeof attempt>> | undefined
        let last = best
        for (const way of ways) {
          if (without?.has(way)) continue
          if (best && way.band !== best.way.band) break
          const next = await attempt(group, way, told, after)
          const { refusal, repeated, passes } = next.plan
          // Smaller tiles are more tiles. The first refusal says more than one about their number.
          if (last && refusal && !passes.length) continue
          last = next
          // Smaller tiles cost more calls, so they must save a tenth of the pixels.
          if (!refusal && (!best || pixelsOf(last.plan) < 0.9 * pixelsOf(best.plan))) best = last
          if (!refusal && !repeated) break
        }
        return best ?? last
      }
      /** The facts of the report must never be the reason why a result does not fit. */
      const choose = async (group: readonly number[], after?: Work, without?: ReadonlySet<Way>) => {
        const told = without ? undefined : await cheapest(group, true, after)
        return told && !told.plan.refusal ? told : cheapest(group, false, after, without)
      }

      const answers: PromiseSettledResult<Answer>[] = []
      const answer = (request: number, result: PromiseSettledResult<Answer>) => {
        answers[request] = result
        answered?.(request, result)
      }
      const fail = (request: number, reason: unknown) =>
        answer(request, { status: 'rejected', reason })
      const runs: Run[] = []

      type Chosen = Awaited<ReturnType<typeof attempt>>
      const start = async ({ group, way, programs, engine, plan }: Chosen) => {
        const running = dry ? [] : engine.run(programs)
        const made = running.map(async (found, i): Promise<Answer> => {
          const numbers = await found
          const program = programs[i]
          const request = requests[group[i] ?? 0]
          if (!program || !request) throw invalidInput('The program gave no result')
          return answerOf(request, program, numbers, jobOf(way.band))
        })
        const results = await Promise.allSettled(
          made.map((answer, i) => programs[i]?.held?.after(answer) ?? answer),
        )
        await engine.idle()
        const { work, memory } = engine
        const complete = results.every(({ status }) => status === 'fulfilled')
        runs.push({
          requests: group,
          plan,
          work,
          complete,
          peakBytes: memory.peak,
          size: way.size,
        })
        for (const [i, result] of results.entries()) {
          const request = group[i] ?? 0
          const { signal } = programs[i] ?? {}
          if (result.status === 'fulfilled' || signal?.aborted || !ranOut(result.reason))
            answer(request, result)
          else late.push({ request, reason: result.reason, ...(group.length > 1 ? {} : { way }) })
        }
        return dry ? plan.work : work
      }
      /** Results that turned out too large. Each runs again alone, in every way that is left. */
      const late: { readonly request: number; readonly reason: unknown; readonly way?: Way }[] = []

      const [way] = ways
      const everyone: number[] = []
      for (const [i, item] of (await way?.built())?.entries() ?? [])
        if (item.status === 'fulfilled') everyone.push(i)
        else fail(i, item.reason)

      let done: Work | undefined
      const together = everyone.length ? await choose(everyone) : undefined
      if (together && !together.plan.refusal) done = await start(together)
      else {
        const fits: number[] = []
        for (const request of everyone) {
          const alone = everyone.length > 1 ? await choose([request]) : together
          const refusal = alone && refusalOf(alone.plan, limit, sources.readerBytes)
          if (refusal) fail(request, refusal)
          else fits.push(request)
        }
        for (let at = 0; at < fits.length; ) {
          let next = await choose(fits.slice(at, at + 1), done)
          for (let end = at + 2; end <= fits.length; end++) {
            const more = await choose(fits.slice(at, end), done)
            if (!more || more.plan.refusal) break
            next = more
          }
          if (!next) break
          at += next.group.length
          done = await start(next)
        }
      }
      const tried = new Map<number, Set<Way>>()
      for (let failed = late.shift(); failed; failed = late.shift()) {
        const { request, reason, way } = failed
        const without = tried.get(request) ?? new Set()
        if (way) without.add(way)
        tried.set(request, without)
        const next = await choose([request], done, without)
        if (next && !next.plan.refusal) done = await start(next)
        else fail(request, reason)
      }
      throwIfAborted(lifetime)
      const decoded = sources.decoded()
      return {
        answers,
        cost: {
          runs,
          ...(decoded ? { decoded } : {}),
          bytesRead: sources.bytesRead(),
        },
      }
    } catch (error) {
      throwIfAborted(lifetime)
      throw error
    }
  })
}
