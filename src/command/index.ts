import { measurementBuild } from '../analysis/measurements/build-id.generated.ts'
import { answered, refused } from '../cli/answer.ts'
import { commandArguments, onceEach } from '../cli/arguments.ts'
import type { CommandHost } from '../cli/host.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { cliReport, inputArgument, sourceOptions } from '../inspect/flags.ts'
import { inspectionLimits } from '../inspect/limits.ts'
import type { Inspection } from '../inspect/types.ts'
import { commandHelp, commandList, commandNamed, commandNames } from './help.ts'
import { filesHost } from './host.ts'
import type { CommandAnswer, CommandFiles, CommandOptions } from './types.ts'

export { type CommandName, commandNames } from './help.ts'
export type * from './types.ts'

const string = { type: 'string' } as const

/** The next command that a report suggests, with a command that is here. */
function withNext({ next, message, ...facts }: Inspection) {
  const [command, ...args] = next ?? []
  const at = args.indexOf('--output')
  const here =
    command === 'convert'
      ? next
      : command === 'preview'
        ? ['view', ...args.slice(0, at < 0 ? undefined : at)].map((arg) =>
            arg === '--region' ? '--zoom' : arg,
          )
        : undefined
  return {
    ...facts,
    ...(here && { next: here }),
    ...(message && {
      message: message.replace(
        /^Use preview\(.*\) for a small picture\.$/u,
        'Use view for a picture.',
      ),
    }),
  }
}

async function inspectWith<File>(
  host: CommandHost<File>,
  args: readonly string[],
  signal: AbortSignal,
) {
  const { positionals, values, tokens } = commandArguments('inspect', args, {
    input: string,
    reader: string,
    dataset: string,
    page: string,
  })
  onceEach(tokens)
  if (positionals.length > 1)
    throw invalidInput(`Unexpected "${positionals.at(-1)}". Use purejsimage inspect --help.`)
  const path = inputArgument(positionals[0], values.input)
  const options = sourceOptions(values, signal, await host.limits(undefined, signal))
  const { can, ...report } = await host.inspect(await host.open(path, signal), options)
  const { commands } = await import('../inspect/commands.ts')
  // The command line can also run programs and extract samples.
  const here = commands(can ?? [], path, { program: host.program, inShell: true }).filter(
    ({ name }) => commandNames.some((known) => known === name),
  )
  return cliReport({ ...withNext(report), ...(here.length && { can: here }) })
}

/** Run a command. The notes of `text` come next to its answer. */
async function run<File>(
  host: CommandHost<File>,
  args: readonly string[],
  signal: AbortSignal,
  files: CommandFiles,
) {
  const [first, ...rest] = args
  const only = args.length === 1
  if (only && (first === '--help' || first === '-h')) return { answer: commandList() }
  if (only && (first === '--version' || first === '-v'))
    return { answer: measurementBuild.packageVersion }
  const name = commandNamed(first)
  if (rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h'))
    return { answer: commandHelp(name) }
  if (name === 'inspect') return { answer: await inspectWith(host, rest, signal) }
  if (name === 'text') {
    const { pageText } = await import('../cli/page.ts')
    const { text, notes, failures } = await pageText(host, rest, signal, files)
    return { answer: text, notes, failures }
  }
  if (name === 'view') {
    const { viewWith } = await import('../view/command.ts')
    return { answer: await viewWith(host, rest, signal) }
  }
  if (name === 'cite') {
    const { citeWithFlags } = await import('../cite/command.ts')
    return { answer: await citeWithFlags(host, rest, signal) }
  }
  const { convertWith } = await import('../convert/command.ts')
  return { answer: await convertWith(host, rest, signal) }
}

/**
 * Run `purejsimage` on the files of any shell, with the flags, answers and exit codes of the command
 * line. It touches nothing but `files`, and it never throws for a wrong file or flag.
 */
export async function runCommand(
  args: readonly string[],
  files: CommandFiles,
  options: CommandOptions = {},
): Promise<CommandAnswer> {
  if (typeof AbortController !== 'function' || typeof AbortSignal !== 'function')
    throw unsupportedOperation('Provide AbortController and AbortSignal to run commands.')
  if (typeof TextDecoder !== 'function' || typeof TextEncoder !== 'function')
    throw unsupportedOperation('Provide TextDecoder and TextEncoder to run commands.')
  const signal = options.signal ?? new AbortController().signal
  // A wrong limit is a mistake of the host, not of the command.
  const { maxOutputBytes, ...reading } = options.limits ?? {}
  inspectionLimits({ ...reading })
  if (maxOutputBytes !== undefined && !(Number.isSafeInteger(maxOutputBytes) && maxOutputBytes > 0))
    throw invalidInput('maxOutputBytes must be a positive safe integer')
  const { host, piped, toPipe } = filesHost(files, options, signal)
  try {
    signal.throwIfAborted()
    const { answer, notes = [], failures } = await run(host, args, signal, files)
    const { stdout, exitCode: code } = answered(answer, args, host.nameOf)
    const exitCode = failures ? 2 : code
    const lines = notes.map((note) => `${JSON.stringify(note)}\n`).join('')
    if (!toPipe()) return { stdout, stderr: lines, exitCode }
    // The bytes go to the next command. Tell only what the new file lost, or which choice is open.
    const same =
      typeof answer === 'object' &&
      'changes' in answer &&
      Array.isArray(answer.changes) &&
      !answer.changes.length
    return { stdout: piped() ?? '', stderr: same ? '' : lines + stdout, exitCode }
  } catch (error) {
    const unknown =
      'This file cannot be read here. It can be damaged, or need more memory than there is.'
    return { stdout: '', ...refused(error, args, host.nameOf, signal.aborted, unknown) }
  }
}
