import { extname, resolve } from 'node:path'
import { commandArguments, onceEach } from '../../cli/arguments.ts'
import { writeFiles } from '../../cli/files.ts'
import { invalidInput } from '../../errors.ts'
import { commandInput, selectionOptions } from '../../inspect/cli.ts'
import { nodeFormats } from '../../inspect/node-formats.ts'
import { fileInfo } from '../../inspect/node-input.ts'
import { checkProgram } from '../check.ts'
import { runTogether, type Want } from '../session.ts'
import { Table } from '../table.ts'

const string = { type: 'string' } as const
const options = {
  output: string,
  reader: string,
  limits: string,
  fonts: string,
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
  sheet: string,
} as const

/** The report names parameters of the block, and the command has a first and a second picture. */
const asFlags = (text: string) =>
  text
    .replaceAll('look({ sheet: true })', '--sheet NEW.png')
    .replaceAll('Set tolerance to 0', 'Use --tolerance 0')
    .replaceAll(/This picture(?= is| has)/gu, 'The second picture')
    .replaceAll('than "with"', 'than the first')
    .replaceAll('of this picture', 'of the second picture')
    .replaceAll('The picture "with"', 'The first picture')

/** The place of the whole picture, which the first row gives. Each change has its own numbers. */
const once = new Set(
  'similarity shiftX shiftY turn scale mirrored variant same inside noise'.split(' '),
)

/** A new PNG file, or a clear error before any work is done. */
async function checkPicture(flag: string, path: string | undefined) {
  if (path === undefined) return
  if (extname(path).toLowerCase() !== '.png' || path.length > 1024)
    throw invalidInput(`Choose a short new .png name for ${flag}.`)
  if (await fileInfo(path)) throw invalidInput('The output file exists already. Choose a new name.')
}

/** `purejsimage compare BEFORE AFTER [--output NEW.png] [--sheet NEW.png]`. Images that differ are not an error. */
export async function compareCommand(args: string[], signal: AbortSignal) {
  const { positionals, tokens, values } = commandArguments('compare', args, options)
  onceEach(tokens)
  const [before, after, ...more] = positionals
  if (!before || !after || more.length)
    throw invalidInput('Use purejsimage compare BEFORE AFTER [--output NEW.png] [--sheet NEW.png].')
  const { output, sheet, align, tolerance, ...flags } = values
  if (align !== undefined && align !== 'auto') throw invalidInput('Use --align auto.')
  if (tolerance !== undefined && !/^\d+(?:\.\d+)?$/u.test(tolerance))
    throw invalidInput('Use a number from 0 for --tolerance.')
  await checkPicture('--output', output)
  await checkPicture('--sheet', sheet)
  if (output !== undefined && sheet !== undefined && resolve(output) === resolve(sheet))
    throw invalidInput('Choose two names for --output and --sheet.')
  const select = await selectionOptions(flags, signal)
  const { commandPage } = await import('../../cli/pdf.ts')
  const { nodeInput } = await import('../../view/node.ts')
  async function input(path: string) {
    const file = commandInput(path)
    const page = await commandPage(file, select, values.fonts)
    const { page: _page, reader: _reader, ...rest } = select
    return { resolve: nodeInput(page?.drawn ?? file).resolve, select: page ? rest : select }
  }
  const steps = checkProgram([
    {
      compare: {
        with: { open: { file: 'before' } },
        ...(align ? { align } : {}),
        ...(tolerance === undefined ? {} : { tolerance: Number(tolerance) }),
      },
    },
  ])
  const inputs = new Map([['before', await input(before)]])
  const pictures = [
    ...(output ? [{ path: output, want: { kind: 'file' } as const }] : []),
    ...(sheet ? [{ path: sheet, want: { kind: 'look', sheet: true } as const }] : []),
  ]
  const wants: Want[] = [{ kind: 'table' }, ...pictures.map(({ want }) => want)]
  const { answers } = await runTogether(
    { ...(await input(after)), platform: async () => nodeFormats },
    wants.map((want) => ({ steps, inputs, want })),
    { signal },
  )
  const [numbers, ...made] = answers.map((answer) => {
    if (answer.status === 'rejected') throw answer.reason
    return answer.value
  })
  if (!(numbers?.value instanceof Table)) throw invalidInput('The comparison gave no numbers.')
  const [whole, ...changes] = numbers.value.rows()
  await writeFiles(
    made.flatMap(({ value }, i) => {
      const path = pictures[i]?.path
      return path && 'bytes' in value && value.bytes ? [{ path, data: value.bytes }] : []
    }),
    signal,
  )
  return {
    schemaVersion: 1,
    ...whole,
    ...(changes.length
      ? {
          changes: changes.map((change) =>
            Object.fromEntries(Object.entries(change).filter(([name]) => !once.has(name))),
          ),
        }
      : {}),
    notes: numbers.notes.map(asFlags),
    report: asFlags(
      sheet ? numbers.report.replace(/\n[^\n]*sheet: true[^\n]*/u, '') : numbers.report,
    ),
    ...(output ? { output } : {}),
    ...(sheet ? { sheet } : {}),
  }
}
