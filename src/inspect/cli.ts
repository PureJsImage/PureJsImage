import { resolveMeasurementLimits } from '../analysis/measurements/source.ts'
import { invalidInput } from '../errors.ts'
import type { InspectionOptions } from './types.ts'

export function indexArgument(value: string, label: string): number {
  if (!/^(?:0|[1-9]\d*)$/u.test(value) || !Number.isSafeInteger(Number(value)))
    throw invalidInput(`Use a nonnegative integer for ${label}`)
  return Number(value)
}

export function inputArgument(positional: string | undefined, input: string | undefined) {
  if ((!input && !positional) || (input !== undefined && positional !== undefined))
    throw invalidInput('Supply one input, either FILE or --input FILE')
  return input || positional || ''
}

interface SourceFlags {
  reader?: string | undefined
  dataset?: string | undefined
  limits?: string | undefined
}

export async function inspectionOptions(
  values: SourceFlags,
  signal: AbortSignal,
): Promise<InspectionOptions> {
  const limits =
    values.limits === undefined
      ? undefined
      : await (await import('../analysis/measurements/directory.ts')).readJobJson(values.limits, {
          signal,
        })
  return {
    signal,
    ...(values.reader !== undefined ? { reader: values.reader } : {}),
    ...(values.dataset !== undefined
      ? { dataset: indexArgument(values.dataset, '--dataset') }
      : {}),
    ...(limits === undefined ? {} : { limits: resolveMeasurementLimits(limits) }),
  }
}

export async function inspectCommand(path: string, values: SourceFlags, signal: AbortSignal) {
  const { inspect } = await import('./node.ts')
  return inspect(path, await inspectionOptions(values, signal))
}
