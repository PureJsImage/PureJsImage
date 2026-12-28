import { invalidInput } from '../errors.ts'
import type { WordOptions } from '../pdf-pages/page-reader.ts'

interface Flag {
  readonly type: 'string' | 'boolean'
  /** The flag may come more often, and its value is a list. */
  readonly multiple?: boolean
}
export type Flags = Readonly<Record<string, Flag>>
type One<F extends Flag> = F['type'] extends 'boolean' ? boolean : string
type Values<O extends Flags> = {
  -readonly [K in keyof O]?: O[K] extends { readonly multiple: true } ? One<O[K]>[] : One<O[K]>
}

/** A flag as it was typed. */
export interface FlagToken {
  readonly kind: 'option'
  readonly name: string
  /** With its dashes. */
  readonly rawName: string
  readonly index: number
  readonly value?: string
  /** The value follows an equals sign. */
  readonly inline?: true
}
type Token = FlagToken | { readonly kind: 'positional'; readonly value: string }

/**
 * Split arguments into flags and the rest, as `parseArgs` of Node.js does. This runs in browsers
 * too. A lone `-` is no flag, because it stands for the standard input.
 */
export function flagTokens(args: readonly string[], options: Flags): Token[] {
  const tokens: Token[] = []
  for (let index = 0; index < args.length; index++) {
    const text = args[index] ?? ''
    if (text === '--') {
      for (const value of args.slice(index + 1)) tokens.push({ kind: 'positional', value })
      break
    }
    if (!text.startsWith('-') || text === '-') {
      tokens.push({ kind: 'positional', value: text })
      continue
    }
    const long = text.startsWith('--')
    const equals = long ? text.indexOf('=') : -1
    const rawName = equals < 0 ? text : text.slice(0, equals)
    const name = rawName.slice(long ? 2 : 1)
    const token = { kind: 'option', name, rawName, index } as const
    if (equals >= 0) {
      tokens.push({ ...token, value: text.slice(equals + 1), inline: true })
      continue
    }
    const next = args[index + 1]
    if (
      long &&
      next !== undefined &&
      Object.hasOwn(options, name) &&
      options[name]?.type === 'string'
    ) {
      tokens.push({ ...token, value: next })
      index++
    } else tokens.push(token)
  }
  return tokens
}

/** Letters to add, remove, change or swap to get from one word to the other. */
function changes(a: string, b: string) {
  let before: number[] = []
  let above = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1]
      const one = Math.min((above[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1)
      const other = (above[j - 1] ?? 0) + (same ? 0 : 1)
      const swapped = a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]
      row.push(Math.min(one, other, swapped ? (before[j - 2] ?? 0) + 1 : other))
    }
    before = above
    above = row
  }
  return above[b.length] ?? 0
}

/** The name that was probably meant, or nothing when none is close. */
export function nearest(name: string, names: readonly string[]): string | undefined {
  const typed = name.toLowerCase()
  const whole = names.find((known) => known === typed)
  if (whole) return whole
  // One of --out and --output is typed for the other.
  const longer = names.filter(
    (known) =>
      Math.min(typed.length, known.length) > 2 &&
      (known.startsWith(typed) || typed.startsWith(known)),
  )
  if (longer.length === 1) return longer[0]
  const [best] = names
    .map((known) => ({ known, count: changes(typed, known) }))
    .filter(({ known, count }) => count <= 2 && 2 * count < Math.max(typed.length, known.length))
    .sort((a, b) => a.count - b.count)
  return best?.known
}

/** Words for a flag that this command does not have, when the nearest name is not enough. */
export type Hint = (name: string, value: string) => string | undefined

/** What is wrong with a flag, or nothing. */
function problemWith(
  command: string,
  args: readonly string[],
  options: Flags,
  { name, rawName, value, index, inline }: FlagToken,
  accepted: readonly string[],
  hint?: Hint,
) {
  if (name === 'help' || name === 'h') return `Use purejsimage ${command} --help on its own.`
  const option =
    Object.hasOwn(options, name) && rawName.startsWith('--') ? options[name] : undefined
  if (!option) {
    const known = nearest(name, accepted)
    const next = args[index + 1] ?? ''
    const better = hint?.(name, value ?? (next.startsWith('-') ? '' : next))
    const page = `Use purejsimage ${command}${command ? ' ' : ''}--help for the flags.`
    return `Unknown flag ${rawName}. ${better ?? (known ? `Did you mean --${known}?` : page)}`
  }
  if (option.type === 'boolean')
    return value === undefined ? undefined : `${rawName} takes no value.`
  // A value that starts with a minus sign can be the next flag. It needs the equals sign.
  if (value === undefined || (!inline && value.length > 1 && value.startsWith('-')))
    return `${rawName} needs a value.`
  return undefined
}

/** `run` writes with --out and other commands with --output. Take the short name for both. */
const withOutput = (args: readonly string[], options: Flags) =>
  options.output && !options.out
    ? args.map((arg) => arg.replace(/^--out(?==|$)/u, '--output'))
    : args

/** The flags and files of a command, with an error that names a wrong flag. `accepted` are the flags to suggest. */
export function commandArguments<const O extends Flags>(
  command: string,
  given: readonly string[],
  options: O,
  accepted: readonly string[] = Object.keys(options),
  hint?: Hint,
) {
  const args = withOutput(given, options)
  const tokens = flagTokens(args, options)
  const positionals: string[] = []
  const found: Record<string, string | boolean | (string | boolean)[]> = {}
  for (const token of tokens) {
    if (token.kind === 'positional') {
      positionals.push(token.value)
      continue
    }
    const problem = problemWith(command, args, options, token, accepted, hint)
    if (problem) throw invalidInput(problem)
    const value = token.value ?? true
    const before = found[token.name]
    if (!options[token.name]?.multiple) found[token.name] = value
    else if (Array.isArray(before)) before.push(value)
    else found[token.name] = [value]
  }
  // Every value has the type of its flag, which was checked above.
  return { values: found as Values<O>, positionals, tokens }
}

/** Refuse a flag that was given twice. The flags in `lists` may come more often. */
export function onceEach(
  tokens: readonly { readonly kind: string; readonly name?: string }[],
  lists: readonly string[] = ['at'],
) {
  const seen = new Set<string>()
  for (const { kind, name = '' } of tokens) {
    if (kind !== 'option' || lists.includes(name)) continue
    if (seen.has(name)) throw invalidInput(`Duplicate --${name}. Keep only one.`)
    seen.add(name)
  }
  return seen
}

/** The value of `--hidden-words`, which needs a program that reads the words. */
export function replaced(reads: boolean, hidden?: string): Pick<WordOptions, 'hiddenWords'> {
  if (hidden === undefined) return {}
  if (hidden !== 'replace' || !reads)
    throw invalidInput('Use --hidden-words replace together with --words tesseract.')
  return { hiddenWords: hidden }
}
