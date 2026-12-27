import { nearest } from '../cli/arguments.ts'
import { isCommand, usageOf } from '../cli/help.ts'
import { invalidInput } from '../errors.ts'

/** The commands of the command line that work on the files of any shell. */
export const commandNames = ['inspect', 'view', 'text', 'cite', 'convert'] as const
export type CommandName = (typeof commandNames)[number]

const names = commandNames.join(', ')

/** The command that was asked for, or what there is instead. */
export function commandNamed(name = ''): CommandName {
  const found = commandNames.find((known) => known === name)
  if (found) return found
  if (!name || name.startsWith('-')) throw invalidInput(`Choose ${names}. Use purejsimage --help.`)
  if (isCommand(name))
    throw invalidInput(
      `This shell has no "${name}". It has ${names}. The command line of the npm package purejsimage has the others.`,
    )
  const known = nearest(name, commandNames)
  throw invalidInput(
    `Unknown command "${name}". ${known ? `Did you mean ${known}?` : `Commands: ${names}.`}`,
  )
}

/** The person who runs the shell sets these, so the help does not list them. */
const forHere = (line: string) =>
  line
    .replace('FILE|URL', 'FILE')
    .replace(/ \[--(?:fonts|limits|words|hidden-words) [^\]]*\]/gu, '')

/** Whoever runs the shell also chooses what reads scans. */
const readsScans = (text: string) => /--(?:hidden-)?words/u.test(text)

/** `purejsimage --help`. An agent reads every line of it, so it is short and no JSON. */
export const commandList = () =>
  [
    ...commandNames.map((name) => usageOf(name).line),
    'A FILE named - is piped input. convert INPUT - pipes the new file on.',
    'Flags and examples: purejsimage COMMAND --help',
  ].join('\n')

/** `purejsimage COMMAND --help`. */
export function commandHelp(command: CommandName) {
  const { commands, examples, result } = usageOf(command)
  // Each way to use cite has other flags. The later ones of inspect belong to the command line.
  const ways = command === 'cite' ? commands : commands.slice(0, 1)
  // The second example of inspect needs a reader of the command line.
  const shown = command === 'inspect' ? examples.slice(0, 1) : examples
  return [
    ...ways.map((way) => `purejsimage ${forHere(way)}`),
    result
      .split(/(?<=\.) /u)
      .filter((sentence) => !readsScans(sentence))
      .join(' '),
    ...shown.filter((text) => !readsScans(text)).map((text) => `Example: ${text}`),
  ].join('\n')
}
