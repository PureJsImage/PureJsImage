import { type ParseArgsConfig, parseArgs } from 'node:util'
import { invalidInput } from '../errors.ts'

type Flags = NonNullable<ParseArgsConfig['options']>
interface Settings<O extends Flags> {
  readonly args: string[]
  readonly options: O
  readonly allowPositionals: true
  readonly tokens: true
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

function problemWith(
  command: string,
  args: string[],
  options: Flags,
  accepted: readonly string[],
  hint?: Hint,
) {
  const { tokens = [] } = parseArgs({
    ...{ args, options },
    strict: false,
    allowPositionals: true,
    tokens: true,
  })
  const page = `Use purejsimage ${command}${command ? ' ' : ''}--help for the flags.`
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    const { name, rawName, value, index } = token
    const option = Object.hasOwn(options, name) ? options[name] : undefined
    if (name === 'help' || name === 'h') return `Use purejsimage ${command} --help on its own.`
    if (!option) {
      const known = nearest(name, accepted)
      const next = args[index + 1] ?? ''
      const better = hint?.(name, value ?? (next.startsWith('-') ? '' : next))
      return `Unknown flag ${rawName}. ${better ?? (known ? `Did you mean --${known}?` : page)}`
    }
    if (option.type === 'string' && (!value || (!token.inlineValue && value.startsWith('-'))))
      return `${rawName} needs a value.`
    if (option.type === 'boolean' && value !== undefined) return `${rawName} takes no value.`
  }
  return `Invalid command-line flags. ${page}`
}

/** `parseArgs`, with an error that names the flag. `accepted` are the flags to suggest. */
export function commandArguments<const O extends Flags>(
  command: string,
  args: string[],
  options: O,
  accepted: readonly string[] = Object.keys(options),
  hint?: Hint,
) {
  try {
    return parseArgs<Settings<O>>({ args, options, allowPositionals: true, tokens: true })
  } catch {
    throw invalidInput(problemWith(command, args, options, accepted, hint))
  }
}

/** Refuse a flag that was given twice. The flags in `lists` may come more often. */
export function onceEach(
  tokens: readonly { readonly kind: string; readonly name?: string }[],
  lists: readonly string[] = ['at'],
) {
  const seen = new Set<string>()
  for (const { kind, name = '' } of tokens) {
    if (kind !== 'option' || lists.includes(name)) continue
    if (seen.has(name)) throw invalidInput(`Duplicate --${name}`)
    seen.add(name)
  }
  return seen
}
