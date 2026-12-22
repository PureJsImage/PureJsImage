import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { Engine, refusalOf } from '../engine/engine.ts'
import type { Plan, Work } from '../engine/plan.ts'
import type { EngineValue } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import type { ProgramStep } from './check.ts'
import { checkFlat, connector, savedProgram } from './connect.ts'
import type { FileOptions, FileResult, Input, PixelsResult } from './engine.ts'
import type { Decoded, SourceOptions } from './source.ts'
import { type Inputs, withSources } from './sources.ts'
import type { Context, Step } from './step.ts'
import type { Table } from './table.ts'

export type Want =
  | { readonly kind: 'table' }
  | { readonly kind: 'pixels' }
  | ({ readonly kind: 'file' } & FileOptions)

/** One result of one program. */
export interface Wanted {
  readonly steps: readonly ProgramStep[]
  /** The files that second images name in `open.file`. */
  readonly inputs?: Inputs
  readonly want: Want
  readonly signal?: AbortSignal
}

export interface Answer {
  readonly value: Table | PixelsResult | FileResult
  /** The steps with every automatic choice replaced by the number that was used. */
  readonly steps: readonly OperationJsonObject[]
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

/** Side of the tiles to try, from fast to small. A smaller tile needs less memory at once. */
const sizes = [256, 128, 64]
/** Parts of a turned photo that are in memory at once. Each part decodes the file again. */
const bands = [1, 1 / 3, 1 / 8]

const pixelsOf = ({ work }: Plan) => Object.values(work.pixels).reduce((sum, n) => sum + n, 0)

/** What a run needs from an input. */
export interface RunInput extends Pick<Input, 'resolve' | 'platform'> {
  readonly select: SourceOptions
}

/**
 * Answer several requests about one input with as few passes as possible. The input is opened once
 * and closed at the end, and nothing stays in memory. One request that fails does not disturb the
 * others.
 */
export async function runTogether(
  { select, resolve, platform: load }: RunInput,
  requests: readonly Wanted[],
  { signal, size: fixed, dry }: SessionOptions = {},
): Promise<{ readonly answers: PromiseSettledResult<Answer>[]; readonly cost?: Cost }> {
  const lifetime = combineAbortSignals(select.signal, signal)
  const options = { ...select, ...(lifetime ? { signal: lifetime } : {}) }
  throwIfAborted(lifetime)
  const main = { file: { resolve }, select: options }
  return withSources(main, requests, load, async (sources, platform) => {
    try {
      const limit = sources.workingBytes
      const build = (band: number) => {
        const connect = connector(sources, main, band)
        return Promise.allSettled(
          requests.map(async (request) => {
            const step = await connect(request)
            checkFlat(step)
            const result = await resultOf(request, step, platform)
            const values = [
              result,
              ...step.automatic.map(({ value }) => value),
              ...(step.checks ?? []),
            ]
            const signal = combineAbortSignals(lifetime, request.signal)
            return { step, values, ...(signal ? { signal } : {}) }
          }),
        )
      }
      /** Take the way with the least work. Every way gives the same results. */
      const choose = async () => {
        let best: Way | undefined
        let last: Way | undefined
        for (const band of sources.turned ? bands : [1]) {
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
            steps: savedProgram(requests[i]?.steps ?? [], step, found),
            notes: step.notes,
          }
        }),
      )
      await engine.idle()
      throwIfAborted(lifetime)
      const decoded = sources.decoded()
      return {
        answers,
        cost: {
          plan,
          work: engine.work,
          ...(decoded ? { decoded } : {}),
          bytesRead: sources.bytesRead(),
          peakBytes: engine.memory.peak,
          size,
        },
      }
    } catch (error) {
      throwIfAborted(lifetime)
      throw error
    }
  })
}
