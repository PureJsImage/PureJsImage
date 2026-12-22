import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { Engine, refusalOf } from '../engine/engine.ts'
import type { Plan, Work } from '../engine/plan.ts'
import type { EngineValue } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { InspectionError, withInput } from '../inspect/inspect.ts'
import type { OperationJsonObject, OperationJsonValue } from '../operations/descriptor.ts'
import type { ProgramStep } from './check.ts'
import { stepFailure } from './definitions.ts'
import type { FileOptions, FileResult, Input, PixelsResult } from './engine.ts'
import { connect as region } from './region/kernel.ts'
import { type Decoded, openSource, type Source, type SourceOptions } from './source.ts'
import { type Context, isExact, type Step } from './step.ts'
import type { Table } from './table.ts'

export type Want =
  | { readonly kind: 'table' }
  | { readonly kind: 'pixels' }
  | ({ readonly kind: 'file' } & FileOptions)

/** One result of one program. */
export interface Wanted {
  readonly steps: readonly ProgramStep[]
  readonly want: Want
  readonly signal?: AbortSignal
}

export interface Answer {
  readonly value: Table | PixelsResult | FileResult
  /** The steps with every automatic choice replaced by the number that was used. */
  readonly steps: readonly OperationJsonObject[]
  /** False when a smaller level was read, or when `resize` made the image smaller. */
  readonly exact: boolean
  /** What was decided for the caller, as plain sentences. */
  readonly notes: readonly string[]
}

/** What a job cost, for `explain()` and for tests. */
export interface Cost {
  readonly plan: Plan
  readonly work: Work
  /** Omitted when the reader does not say how the file is stored. */
  readonly decoded?: Decoded
  /** Bytes read from the input after its headers. */
  readonly bytesRead: number
  readonly peakBytes: number
  /** About the side of the tiles that were kept. */
  readonly size: number
}

export interface SessionOptions {
  readonly signal?: AbortSignal
  /** Side of the tiles that are kept. Results do not depend on it. For tests. */
  readonly size?: number
  /** Only plan the job. The headers are read and no pixels. There are no answers. */
  readonly dry?: boolean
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
    if (current.source) images.set('source', current.source)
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

/**
 * Answer several requests about one input with as few passes as possible. The input is opened once
 * and closed at the end, and nothing stays in memory. One request that fails does not disturb the
 * others.
 */
export async function runTogether(
  { select, resolve, platform: load }: Input & { readonly select: SourceOptions },
  requests: readonly Wanted[],
  { signal, size: fixed, dry }: SessionOptions = {},
): Promise<{ readonly answers: PromiseSettledResult<Answer>[]; readonly cost?: Cost }> {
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
      const build = async (band: number) => {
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
      /** Take the way with the least work. Every way gives the same results. */
      const choose = async () => {
        let best: Way | undefined
        let last: Way | undefined
        for (const band of opened.turned ? bands : [1]) {
          const built = await build(band)
          for (const size of fixed ? [fixed] : sizes) {
            last = attempt(built, size)
            const { refusal, repeated } = last.plan
            // Smaller tiles cost more calls, so they must save a tenth of the pixels.
            if (!refusal && (!best || pixelsOf(last.plan) < 0.9 * pixelsOf(best.plan))) best = last
            if (!refusal && !repeated) break
          }
          if (best) return best
        }
        return last
      }
      type Way = ReturnType<typeof attempt>
      const attempt = (built: Awaited<ReturnType<typeof build>>, size: number) => {
        const programs = built.flatMap((item) => (item.status === 'fulfilled' ? [item.value] : []))
        const engine = new Engine(limit, { size })
        return { built, size, programs, engine, plan: engine.plan(programs) }
      }
      const chosen = await choose()
      if (!chosen) throw invalidInput('There is nothing to do')
      const { built, engine, plan, size } = chosen
      const refusal = refusalOf(plan, limit)
      const running = refusal || dry ? [] : engine.run(chosen.programs)
      let next = 0
      const answers = await Promise.allSettled(
        (dry ? [] : built).map(async (item, i): Promise<Answer> => {
          if (item.status === 'rejected') throw item.reason
          if (refusal) throw refusal
          const { step } = item.value
          const [value, ...found] = (await running[next++]) ?? []
          if (!isAnswer(value)) throw invalidInput('The program gave no result')
          return {
            value,
            steps: saved(requests[i]?.steps ?? [], step, found),
            exact: isExact(step),
            notes: step.notes,
          }
        }),
      )
      await engine.idle()
      throwIfAborted(lifetime)
      const { decoded } = opened
      return {
        answers,
        cost: {
          plan,
          work: engine.work,
          ...(decoded ? { decoded: { ...decoded() } } : {}),
          bytesRead: session.meter.snapshot().bytes,
          peakBytes: engine.memory.peak,
          size,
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
