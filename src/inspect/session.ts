import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { withSourceSession } from '../source.ts'
import type { acquire, Session } from './inspect.ts'
import {
  type ExtractResult,
  extractIn,
  type PointOptions,
  type PointResult,
  pointIn,
} from './native.ts'
import { checkOptions } from './options.ts'
import type { PreviewOptions, PreviewPlatform, PreviewResult } from './preview.ts'
import type { SelectionOptions } from './selection.ts'
import type { Inspection, InspectionOptions } from './types.ts'

type Selection<T> = Omit<T, 'name' | 'companions' | 'reader' | 'limits'>

/** A single stable input for interactive use. Finish or cancel each read before starting another. */
export interface InspectionSession {
  readonly inspection: Inspection
  preview(options?: Selection<PreviewOptions>): Promise<PreviewResult>
  readPoint(options: Selection<PointOptions>): Promise<PointResult>
  extract(options?: Selection<SelectionOptions>): Promise<ExtractResult>
  close(): Promise<void>
}

type Active = Awaited<ReturnType<typeof acquire>>

export function interactive(
  initial: Active,
  platform: () => Promise<PreviewPlatform>,
  { signal: lifetime, page, dataset }: InspectionOptions,
): InspectionSession {
  function selected<T extends SelectionOptions>(options: T) {
    if (options.page !== undefined || options.dataset !== undefined) return options
    if (page !== undefined) return { ...options, page }
    if (dataset !== undefined) return { ...options, dataset }
    return options
  }

  let active: Active | undefined = initial
  let busy = false
  async function run<T>(
    options: { dataset?: number; signal?: AbortSignal },
    execute: (session: Session) => Promise<T>,
  ) {
    if (!active) throw invalidInput('Inspection is closed')
    if (busy) throw invalidInput('Inspection is busy')
    throwIfAborted(lifetime)
    throwIfAborted(options.signal)
    const { dataset } = options
    if (
      dataset !== undefined &&
      (!Number.isSafeInteger(dataset) || dataset < 0 || dataset >= active.inspection.datasetCount)
    )
      throw invalidInput(
        `This file has ${active.inspection.datasetCount} dataset${active.inspection.datasetCount === 1 ? '' : 's'}. Set "dataset" to an index from 0 through ${active.inspection.datasetCount - 1}.`,
      )
    busy = true
    const session = active
    try {
      session.meter.beginExecution()
      const result = await withSourceSession(session.raw, () => execute(session))
      throwIfAborted(lifetime)
      throwIfAborted(options.signal)
      session.meter.snapshot()
      return result
    } finally {
      busy = false
    }
  }

  const session: InspectionSession = {
    inspection: Object.freeze(initial.inspection),
    async preview(options = {}) {
      checkOptions('preview', options, true)
      return run(options, async (current) => {
        const { previewIn } = await import('./preview.ts')
        return previewIn(current, selected(options), await platform())
      })
    },
    async readPoint(options) {
      checkOptions('readPoint', options, true)
      return run(options, (current) => pointIn(current, selected(options)))
    },
    async extract(options = {}) {
      checkOptions('extract', options, true)
      return run(options, (current) => extractIn(current, selected(options)))
    },
    async close() {
      if (!active) return
      if (busy) throw invalidInput('Inspection is busy')
      const { opened } = active
      active = undefined
      if (opened.kind === 'native') await opened.document.close?.()
    },
  }
  return Object.freeze(session)
}
