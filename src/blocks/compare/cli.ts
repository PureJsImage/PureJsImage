import { extname } from 'node:path'
import { commandArguments, onceEach } from '../../cli/arguments.ts'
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
  page: string,
  dataset: string,
  axes: string,
  at: { type: 'string', multiple: true },
  channel: string,
  frame: string,
  level: string,
  region: string,
  align: string,
  tolerance: string,
} as const

/** The report names parameters of the block, and the command has a first and a second picture. */
const asFlags = (text: string) =>
  text
    .replaceAll('Set tolerance to 0', 'Use --tolerance 0')
    .replaceAll(/This picture(?= is| has)/gu, 'The second picture')
    .replaceAll('than "with"', 'than the first')
    .replaceAll('The picture "with"', 'The first picture')

/** `purejsimage compare BEFORE AFTER [--output NEW.png]`. Images that differ are not an error. */
export async function compareCommand(args: string[], signal: AbortSignal) {
  const { positionals, tokens, values } = commandArguments('compare', args, options)
  onceEach(tokens)
  const [before, after, ...more] = positionals
  if (!before || !after || more.length)
    throw invalidInput('Use purejsimage compare BEFORE AFTER [--output NEW.png].')
  const { output, align, tolerance, ...flags } = values
  if (align !== undefined && align !== 'auto') throw invalidInput('Use --align auto.')
  if (tolerance !== undefined && !/^\d+(?:\.\d+)?$/u.test(tolerance))
    throw invalidInput('Use a number from 0 for --tolerance.')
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
  const steps = checkProgram([
    {
      compare: {
        with: { open: { file: 'before' } },
        ...(align ? { align } : {}),
        ...(tolerance === undefined ? {} : { tolerance: Number(tolerance) }),
      },
    },
  ])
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
    notes: numbers.notes.map(asFlags),
    report: asFlags(numbers.report),
    ...(output ? { output } : {}),
  }
}
