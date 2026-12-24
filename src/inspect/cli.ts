import {
  cliReport,
  commandInput,
  planeOptions,
  type SelectionFlags,
  type SourceFlags,
  sourceOptions,
} from './flags.ts'
import { inspectionLimits } from './limits.ts'

export * from './flags.ts'

interface LimitsFlag {
  limits?: string | undefined
}

/** The limits in the file that `--limits` names. */
export async function limitsFrom(path: string | undefined, signal: AbortSignal) {
  if (path === undefined) return
  const { readJobJson } = await import('../analysis/measurements/directory.ts')
  return inspectionLimits(await readJobJson(path, { signal }))
}

export const inspectionOptions = async (values: SourceFlags & LimitsFlag, signal: AbortSignal) =>
  sourceOptions(values, signal, await limitsFrom(values.limits, signal))

export const selectionOptions = async (values: SelectionFlags & LimitsFlag, signal: AbortSignal) =>
  planeOptions(values, signal, await limitsFrom(values.limits, signal))

export async function inspectCommand(
  path: string,
  values: SourceFlags & LimitsFlag,
  signal: AbortSignal,
) {
  const { inspect } = await import('./node.ts')
  return cliReport(await inspect(commandInput(path), await inspectionOptions(values, signal)))
}
