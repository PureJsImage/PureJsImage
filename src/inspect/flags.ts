import { ImageError, invalidInput } from '../errors.ts'
import { quoted } from './pdf-hint.ts'
import type { SelectionOptions } from './selection.ts'
import type { InspectionLimits, InspectionOptions } from './types.ts'

export function indexArgument(value: string, label: string): number {
  if (!/^(?:0|[1-9]\d*)$/u.test(value) || !Number.isSafeInteger(Number(value)))
    throw invalidInput(`Use a nonnegative integer for ${label}`)
  return Number(value)
}

/** OpenEXR channels have names, such as R or diffuse.R. */
export function channelArgument(value: string) {
  return /^\d+$/u.test(value) ? indexArgument(value, '--channel') : value
}

export function pair(value: string, label: string) {
  const [a, b, ...extra] = value.split(',')
  if (!a?.trim() || !b?.trim() || extra.length)
    throw invalidInput(`Use two comma-separated values for --${label}`)
  return [a, b] as const
}

export function regionArgument(value: string) {
  const [x, y, width, height, ...rest] = value.split(',').map((n) => indexArgument(n, '--region'))
  if (x === undefined || y === undefined || !width || !height || rest.length)
    throw invalidInput('Use --region X,Y,WIDTH,HEIGHT')
  return { x, y, width, height }
}

export function atArgument(values: readonly string[]): Record<string, number>
export function atArgument(
  values: readonly string[],
  allowAll: true,
): Record<string, number | 'all'>
export function atArgument(values: readonly string[], allowAll = false) {
  const entries = new Map<string, number | 'all'>()
  for (const value of values) {
    const [axis, index, ...rest] = value.split('=')
    if (
      !axis ||
      index === undefined ||
      entries.has(axis) ||
      rest.length ||
      !/^[a-z][a-z0-9-]{0,63}$/iu.test(axis)
    )
      throw invalidInput('Use --at AXIS=INDEX once per fixed axis')
    entries.set(axis, allowAll && index === 'all' ? 'all' : indexArgument(index, '--at'))
  }
  return Object.fromEntries(entries)
}

export function inputArgument(positional: string | undefined, input: string | undefined) {
  if ((!input && !positional) || (input !== undefined && positional !== undefined))
    throw invalidInput('Supply one input, either FILE or --input FILE')
  return input || positional || ''
}

export function isHttpInput(value: string) {
  return /^https?:/iu.test(value)
}

export function commandInput(value: string) {
  if (!isHttpInput(value)) return value
  try {
    return new URL(value)
  } catch {
    throw invalidInput('Use a valid HTTP or HTTPS URL')
  }
}

// Inspector messages quote option names. Translate only those names at the CLI boundary.
export function cliMessage(message: string) {
  return message
    .replaceAll('"contactSheet.axis"', '--axis')
    .replaceAll('"point.reference"', '--like')
    .replaceAll('Set "tolerantDecoding" to "partial"', 'Add --tolerant-decoding partial')
    .replace(/"at\.([a-z][a-z0-9-]*)"/giu, '--at $1=INDEX')
    .replace(/"(page|dataset|reader|limits|axes|at|region|level|height|point|resume)"/gu, '--$1')
}

/**
 * Messages have the name of a PDF. The next command needs its path or address, as it was typed.
 * `basename` gives the last part of a path.
 */
export function typedPath(
  message: string,
  args: readonly string[],
  basename: (path: string) => string,
) {
  let text = message
  for (const arg of args) {
    const name = typeof URL === 'function' && URL.canParse(arg) ? new URL(arg).pathname : arg
    text = text.replaceAll(` ${quoted(basename(name))} --page `, () => ` ${quoted(arg)} --page `)
  }
  return text
}

/** A reader can ask for a choice before a program can suggest one. */
export function readerChoice(error: unknown) {
  if (!(error instanceof ImageError) || !error.code.startsWith('CHOOSE_')) return
  return {
    schemaVersion: 1,
    status: 'choice-needed' as const,
    code: error.code,
    message: cliMessage(error.message),
  }
}

export function cliReport<T extends { readonly message?: string }>(report: T) {
  return report.message ? { ...report, message: cliMessage(report.message) } : report
}

export interface SourceFlags {
  page?: string | undefined
  reader?: string | undefined
  dataset?: string | undefined
}

/** Which image of a file to read. `limits` are ready to use, because the flag names a file. */
export const sourceOptions = (
  values: SourceFlags,
  signal: AbortSignal,
  limits?: InspectionLimits,
): InspectionOptions => ({
  signal,
  ...(values.page !== undefined ? { page: indexArgument(values.page, '--page') } : {}),
  ...(values.reader !== undefined ? { reader: values.reader } : {}),
  ...(values.dataset !== undefined ? { dataset: indexArgument(values.dataset, '--dataset') } : {}),
  ...(limits ? { limits } : {}),
})

export interface SelectionFlags extends SourceFlags {
  axes?: string | undefined
  at?: string[] | undefined
  level?: string | undefined
  frame?: string | undefined
  channel?: string | undefined
  region?: string | undefined
  'tolerant-decoding'?: string | undefined
}

export function toleranceArgument(value: string) {
  if (value === 'partial') return value
  if (value === 'true' || value === 'false') return value === 'true'
  throw invalidInput('Use --tolerant-decoding with partial, true or false')
}

export const planeOptions = (
  values: SelectionFlags,
  signal: AbortSignal,
  limits?: InspectionLimits,
): SelectionOptions => ({
  ...sourceOptions(values, signal, limits),
  ...(values.axes !== undefined ? { axes: pair(values.axes, 'axes') } : {}),
  ...(values.at ? { at: atArgument(values.at) } : {}),
  ...(values.level !== undefined ? { level: indexArgument(values.level, '--level') } : {}),
  ...(values.frame !== undefined ? { frame: indexArgument(values.frame, '--frame') } : {}),
  ...(values.channel !== undefined ? { channel: channelArgument(values.channel) } : {}),
  ...(values.region !== undefined ? { region: regionArgument(values.region) } : {}),
  ...(values['tolerant-decoding'] !== undefined
    ? { tolerantDecoding: toleranceArgument(values['tolerant-decoding']) }
    : {}),
})
