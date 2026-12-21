import { parseArgs } from 'node:util'
import { invalidInput } from '../errors.ts'
import { cliReport, indexArgument, inputArgument, inspectionOptions, pair } from './cli.ts'
import { scanDirectory, scanToFile } from './node.ts'

const string = { type: 'string' } as const
const options = {
  input: string,
  output: string,
  limits: string,
  'contact-sheet': string,
  thumbnails: { type: 'boolean' },
  resume: { type: 'boolean' },
  strict: { type: 'boolean' },
  width: string,
  point: string,
  like: string,
} as const

function argumentsFor(args: string[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true, tokens: true })
  } catch {
    throw invalidInput('Invalid scan flags. Use scan --help.')
  }
}

export async function scanCommand(args: string[], signal: AbortSignal) {
  const { values, positionals, tokens } = argumentsFor(args)
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    if (seen.has(token.name)) throw invalidInput(`Duplicate --${token.name}`)
    seen.add(token.name)
  }
  if (positionals.length > 1) throw invalidInput('Supply one input directory')
  const directory = inputArgument(positionals[0], values.input)
  const common = { ...(await inspectionOptions(values, signal)), strict: values.strict ?? false }
  if (!values.output) {
    if ([...seen].some((name) => !['input', 'limits', 'strict'].includes(name)))
      throw invalidInput('Use --output FILE.json to save scan results')
    const inventory = await scanDirectory(directory, common)
    return { ...inventory, entries: inventory.entries.map(cliReport) }
  }
  if (values.width !== undefined && !values.thumbnails && !values['contact-sheet'])
    throw invalidInput('Use --width with --thumbnails or --contact-sheet')
  if (values['contact-sheet'] === '') throw invalidInput('Specify a .png contact sheet')
  if ((values.point === undefined) !== (values.like === undefined))
    throw invalidInput('Supply --point X,Y with --like RELATIVE_NAME')
  const coordinates = values.point === undefined ? undefined : pair(values.point, 'point')
  if (coordinates && !values.like) throw invalidInput('Choose a --like reference')
  return scanToFile(directory, {
    ...common,
    output: values.output,
    thumbnails: values.thumbnails ?? false,
    resume: values.resume ?? false,
    ...(values.width !== undefined ? { width: indexArgument(values.width, '--width') } : {}),
    ...(values['contact-sheet'] ? { contactSheet: values['contact-sheet'] } : {}),
    ...(coordinates && values.like
      ? {
          point: {
            x: indexArgument(coordinates[0], '--point'),
            y: indexArgument(coordinates[1], '--point'),
            reference: values.like,
          },
        }
      : {}),
  })
}
