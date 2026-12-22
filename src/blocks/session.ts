import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { Engine, refusalOf } from '../engine/engine.ts'
import { NoRoom } from '../engine/memory.ts'
import type { Plan, Work } from '../engine/plan.ts'
import type { EngineValue } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { InspectionError, withInput } from '../inspect/inspect.ts'
import type { OperationJsonObject, OperationJsonValue } from '../operations/descriptor.ts'
import type { ProgramStep } from './check.ts'
import { stepFailure } from './definitions.ts'
import type { Input, PixelsResult } from './engine.ts'
import { connect as region } from './region/kernel.ts'
import type { FileRequest, WrittenFile } from './results/file.ts'
import type { LookOptions, Picture } from './results/picture.ts'
import { type Decoded, openSource, type Source, type SourceOptions } from './source.ts'
import { type Context, isExact, type Step } from './step.ts'
import type { Table } from './table.ts'

export type Want =
  | { readonly kind: 'table' }
  | { readonly kind: 'pixels' }
  | ({ readonly kind: 'file' } & FileRequest)
  /** Painted, but not encoded yet. */
  | ({ readonly kind: 'picture' } & LookOptions)

/** One result of one program. */
export interface Wanted {
  readonly steps: readonly ProgramStep[]
  readonly want: Want
  readonly signal?: AbortSignal
}

export interface Answer {
  readonly value: Table | PixelsResult | WrittenFile | Picture
  /** The steps with every automatic choice replaced by the number that was used. */
  readonly steps: readonly OperationJsonObject[]
  /** False when a smaller level was read, or when `resize` made the image smaller. */
  readonly exact: boolean
  /** What was decided for the caller, as plain sentences. */
  readonly notes: readonly string[]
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
  /** Only plan the job. The headers are read and no pixels. There are no answers. */
  readonly dry?: boolean
  /** Called for each request as soon as it is finished. Then its memory belongs to the caller. */
  readonly answered?: (request: number, result: PromiseSettledResult<Answer>) => void
}

/** Follow the steps of one program. Programs that begin alike share their steps. */
async function connect(steps: readonly ProgramStep[], made: Map<string, Promise<Step>>) {
  const source = await made.get('')
  if (!source) throw invalidInput('There is no source')
  const images = new Map([['source', source]])
  let current = source
  let key = ''
  for (const [index, { block, definition, values, name }] of steps.entries()) {
    key += JSON.stringify([block, values, name])
    const known = made.get(key)
    const input = current
    const context: Context = { step: index + 1, block, images: new Map(images) }
    const next =
      known ??
      definition
        .load()
        .then(({ connect }) => connect(input, values, context))
        .catch((error: unknown) => {
          throw stepFailure(index + 1, block, error)
        })
    made.set(key, next)
    current = await next
    for (const [earlier, step] of current.earlier ?? []) images.set(earlier, step)
    if (name) images.set(name, current)
  }
  return current
}

async function resultOf(
  { steps, want }: Wanted,
  step: Step,
  platform: Awaited<ReturnType<Input['platform']>>,
): Promise<EngineValue<Answer['value']>> {
  const context: Context = {
    step: steps.length,
    block: steps.at(-1)?.block ?? 'open',
    images: new Map(),
  }
  if (want.kind === 'pixels') return (await import('./results/pixels.ts')).pixelsOf(context, step)
  if (want.kind === 'file') {
    const { kind: _kind, ...options } = want
    return (await import('./results/file.ts')).fileOf(context, step, options, platform)
  }
  if (want.kind === 'picture')
    return (await import('./results/picture.ts')).pictureOf(context, step, want)
  if (step.table) return step.table
  throw invalidInput('table() needs a step that measures. Add objects or statistics.')
}

function isAnswer(value: unknown): value is Answer['value'] {
  return typeof value === 'object' && value !== null && ('rowCount' in value || 'width' in value)
}

/** The program as a caller saves it, with the numbers that were found. */
function saved(steps: readonly ProgramStep[], { automatic }: Step, found: readonly unknown[]) {
  return steps.map(({ block, values, name }, i): OperationJsonObject => {
    const used: Record<string, OperationJsonValue> = { ...values }
    automatic.forEach(({ step, parameter }, a) => {
      if (step === i + 1) used[parameter] = Number(found[a])
    })
    return { [block]: used, ...(name ? { name } : {}) }
  })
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

/**
 * Answer several requests about one input with as few passes as possible. The input is opened once
 * and closed at the end, and nothing stays in memory. One request that fails does not disturb the
 * others. A request that fits alone is always answered: when all together need too much memory,
 * smaller groups run one after another.
 */
export async function runTogether(
  { select, resolve, platform: load }: Input & { readonly select: SourceOptions },
  requests: readonly Wanted[],
  { signal, size: fixed, dry, answered }: SessionOptions = {},
): Promise<{ readonly answers: PromiseSettledResult<Answer>[]; readonly cost: Cost }> {
  const lifetime = combineAbortSignals(select.signal, signal)
  const options = { ...select, ...(lifetime ? { signal: lifetime } : {}) }
  throwIfAborted(lifetime)
  const input = await resolve(options)
  return withInput(input.input, input.options, async (session) => {
    const platform = await load()
    let source: Source | undefined
    try {
      source = await openSource(session, options, platform).catch((error: unknown) => {
        throwIfAborted(lifetime)
        throw error instanceof InspectionError ? error : stepFailure(0, 'open', error)
      })
      const opened = source
      const limit = session.inspection.limits.maxWorkingBytes - opened.readerBytes
      const build = (band: number) => {
        const first = opened.step(band)
        const context: Context = { step: 0, block: 'open', images: new Map() }
        const { x = 0, y = 0, width = 0, height = 0 } = select.region ?? {}
        const start = select.region ? region(first, { x, y, width, height }, context) : first
        const made = new Map([['', Promise.resolve(start)]])
        return Promise.allSettled(
          requests.map(async (request) => {
            const step = await connect(request.steps, made)
            const result = await resultOf(request, step, platform)
            const values = [result, ...step.automatic.map(({ value }) => value)]
            const signal = combineAbortSignals(lifetime, request.signal)
            return { step, values, ...(signal ? { signal } : {}) }
          }),
        )
      }
      const ways = (opened.turned ? bands : [1]).flatMap((band) => {
        let made: ReturnType<typeof build> | undefined
        const built = () => {
          made ??= build(band)
          return made
        }
        return (fixed ? [fixed] : sizes).map((size) => ({ band, size, built }))
      })
      type Way = (typeof ways)[number]

      const attempt = async (group: readonly number[], way: Way, after?: Work) => {
        const built = await way.built()
        const programs = group.flatMap((i) => {
          const item = built[i]
          return item?.status === 'fulfilled' ? [item.value] : []
        })
        const engine = new Engine(limit, { size: way.size, ...(after ? { after } : {}) })
        return { group, way, programs, engine, plan: engine.plan(programs) }
      }
      /** Take the way with the least work. Every way gives the same results. */
      const choose = async (group: readonly number[], after?: Work, without?: ReadonlySet<Way>) => {
        let best: Awaited<ReturnType<typeof attempt>> | undefined
        let last = best
        for (const way of ways) {
          if (without?.has(way)) continue
          if (best && way.band !== best.way.band) break
          last = await attempt(group, way, after)
          const { refusal, repeated } = last.plan
          // Smaller tiles cost more calls, so they must save a tenth of the pixels.
          if (!refusal && (!best || pixelsOf(last.plan) < 0.9 * pixelsOf(best.plan))) best = last
          if (!refusal && !repeated) break
        }
        return best ?? last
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
        const results = await Promise.allSettled(
          running.map(async (found, i): Promise<Answer> => {
            const [value, ...numbers] = await found
            const step = programs[i]?.step
            if (!step || !isAnswer(value)) throw invalidInput('The program gave no result')
            const { steps } = requests[group[i] ?? 0] ?? { steps: [] }
            const { notes } = step
            return { value, steps: saved(steps, step, numbers), exact: isExact(step), notes }
          }),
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
          const refusal = alone && refusalOf(alone.plan, limit, opened.readerBytes)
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
      const { decoded } = opened
      return {
        answers,
        cost: {
          runs,
          ...(decoded ? { decoded: { ...decoded() } } : {}),
          bytesRead: session.meter.snapshot().bytes,
        },
      }
    } catch (error) {
      throwIfAborted(lifetime)
      throw error
    } finally {
      await source?.close()
    }
  })
}
