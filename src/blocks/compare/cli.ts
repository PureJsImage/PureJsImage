import { extname } from 'node:path'
import { parseArgs } from 'node:util'
import { invalidInput } from '../../errors.ts'
import { commandInput, selectionOptions } from '../../inspect/cli.ts'
import { nodeFormats } from '../../inspect/node-formats.ts'
import { fileInfo, localInput } from '../../inspect/node-input.ts'
import { writeNewFiles } from '../../inspect/output.ts'
import { checkProgram } from '../check.ts'
import { runTogether, type Want } from '../session.ts'
import type { FileInput } from '../sources.ts'
import { Table } from '../table.ts'

const string = { type: 'string' } as const
const options = {
  output: string,
  reader: string,
  limits: string,
  dataset: string,
  axes: string,
  at: { type: 'string', multiple: true },
  channel: string,
  frame: string,
  level: string,
  region: string,
} as const

function argumentsFor(args: string[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true, tokens: true })
  } catch {
    throw invalidInput('Invalid command-line flags. Use --help.')
  }
}

const program = [{ compare: { with: { open: { file: 'before' } } } }]

/** `purejsimage compare BEFORE AFTER [--output NEW.png]`. Images that differ are not an error. */
export async function compareCommand(args: string[], signal: AbortSignal) {
  const { positionals, tokens, values } = argumentsFor(args)
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== 'option' || token.name === 'at') continue
    if (seen.has(token.name)) throw invalidInput(`Duplicate --${token.name}`)
    seen.add(token.name)
  }
  const [before, after, ...more] = positionals
  if (!before || !after || more.length)
    throw invalidInput('Use purejsimage compare BEFORE AFTER [--output NEW.png].')
  const { output, ...flags } = values
  if (output !== undefined) {
    if (extname(output).toLowerCase() !== '.png' || output.length > 1024)
      throw invalidInput('Choose a short new .png name for --output.')
    if (await fileInfo(output))
      throw invalidInput('The output file exists already. Choose a new name.')
  }
  const select = await selectionOptions(flags, signal)
  const input = (path: string): FileInput => ({
    resolve: (given) => localInput(commandInput(path), given),
    select,
  })
  const steps = checkProgram(program)
  const inputs = new Map([['before', input(before)]])
  const wants: Want[] = [{ kind: 'table' }, ...(output ? [{ kind: 'file' } as const] : [])]
  const { answers } = await runTogether(
    { ...input(after), select, platform: async () => nodeFormats },
    wants.map((want) => ({ steps, inputs, want })),
    { signal },
  )
  const [numbers, picture] = answers.map((answer) => {
    if (answer.status === 'rejected') throw answer.reason
    return answer.value
  })
  if (!(numbers?.value instanceof Table)) throw invalidInput('The comparison gave no numbers.')
  const [whole, ...changes] = numbers.value.rows()
  if (output && picture && 'bytes' in picture.value)
    await writeNewFiles([{ path: output, data: picture.value.bytes }], signal)
  return {
    schemaVersion: 1,
    ...whole,
    ...(changes.length
      ? { changes: changes.map(({ similarity: _similarity, ...change }) => change) }
      : {}),
    notes: numbers.notes,
    ...(output ? { output } : {}),
  }
}
