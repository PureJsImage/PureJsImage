import { commandArguments, onceEach } from '../cli/arguments.ts'
import { endingOf, endings, formatsOf } from '../cli/files.ts'
import { ImageError, invalidInput } from '../errors.ts'
import {
  atArgument,
  channelArgument,
  cliMessage,
  commandInput,
  indexArgument,
  inspectionOptions,
  pair,
  readerChoice,
  regionArgument,
} from '../inspect/cli.ts'
import { fileInfo } from '../inspect/node-input.ts'
import { writeNewFile, writeNewFiles } from '../inspect/output.ts'
import { FileSink } from '../node-sink.ts'
import {
  ChoiceError,
  type ConvertOptions,
  type ConvertRecipe,
  convert,
  folderSink,
} from './node.ts'
import { checkRecipe, isPictureFormat } from './recipe.ts'
import { formatName } from './report.ts'

const string = { type: 'string' } as const
const options = {
  reader: string,
  limits: string,
  fonts: string,
  page: string,
  dataset: string,
  axes: string,
  at: { type: 'string', multiple: true },
  kind: string,
  stored: { type: 'boolean' },
  channel: string,
  component: string,
  frame: string,
  region: string,
  range: string,
  palette: string,
  background: string,
  width: string,
  height: string,
  'max-pixels': string,
  fit: string,
  format: string,
  accept: string,
  quality: string,
  lossless: { type: 'boolean' },
  'max-bytes': string,
  'max-base64-bytes': string,
  choose: string,
} as const

const numbers = {
  page: 'page',
  dataset: 'dataset',
  component: 'component',
  frame: 'frame',
  width: 'width',
  height: 'height',
  'max-pixels': 'maxPixels',
  quality: 'quality',
  'max-bytes': 'maxBytes',
  'max-base64-bytes': 'maxBase64Bytes',
} as const
const flagNames: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(numbers).map(([flag, field]) => [field, flag]),
)

/** Recipe messages quote field names. Show them as flags. */
const flagMessage = (message: string) =>
  cliMessage(message).replace(/"([a-zA-Z0-9]+)"/gu, (quoted, name: string) =>
    Object.hasOwn(options, name) || flagNames[name] ? `--${flagNames[name] ?? name}` : quoted,
  )

const argumentsFor = (args: string[]) => commandArguments('convert', args, options)

function readRecipe(
  { reader: _reader, limits: _limits, ...values }: ReturnType<typeof argumentsFor>['values'],
  named: string | undefined,
): ConvertRecipe {
  const fields: Record<string, unknown> = {}
  for (const [flag, field] of Object.entries(numbers)) {
    const value = values[flag as keyof typeof numbers]
    if (value !== undefined) fields[field] = indexArgument(value, `--${flag}`)
  }
  const { axes, at, region, range, accept, channel } = values
  if (channel !== undefined) fields.channel = channelArgument(channel)
  for (const field of [
    'kind',
    'stored',
    'palette',
    'background',
    'fit',
    'lossless',
    'choose',
  ] as const)
    fields[field] = values[field]
  if (axes !== undefined) fields.axes = pair(axes, 'axes')
  if (at) fields.at = atArgument(at, true)
  if (region !== undefined) fields.region = regionArgument(region)
  if (range !== undefined)
    fields.range = range === 'auto' ? range : pair(range, 'range').map(Number)
  if (accept !== undefined) fields.accept = accept.split(',').map((name) => name.trim())
  fields.format = values.format ?? (accept === undefined ? named : undefined)
  if (fields.format === undefined && accept === undefined)
    throw invalidInput(
      `Set --format, or end the output name in ${Object.keys(endings).join(', ')}.`,
    )
  return checkRecipe(fields)
}

function checkName(output: string, format: string) {
  const named = formatsOf(output)
  if (named && !named.some((known) => known === format))
    throw invalidInput(
      `The output is ${formatName(format)}, but its name ends in ${endingOf(output)}. Choose a name that fits.`,
    )
}

/** Files of numbers can be large, so they go to disk while they are made. */
async function convertToDisk(
  input: Parameters<typeof convert>[0],
  output: string,
  recipe: ConvertRecipe,
  options: ConvertOptions,
) {
  if (recipe.format === 'ome-zarr' && !/\.(?:zip|ozx)$/iu.test(output))
    return convert(input, recipe, { ...options, sink: folderSink(output) })
  return writeNewFile(
    output,
    (path) => convert(input, recipe, { ...options, sink: new FileSink(path) }),
    options.signal,
  )
}

/** `purejsimage convert INPUT OUTPUT [options]`. A needed choice is a result, not an error. */
export async function convertCommand(args: string[], signal: AbortSignal) {
  const { positionals, tokens, values } = argumentsFor(args)
  onceEach(tokens)
  const [input, output, ...more] = positionals
  if (!input || !output || more.length)
    throw invalidInput('Use purejsimage convert INPUT OUTPUT [options].')
  if (output.length > 1024) throw invalidInput('Choose a shorter output name.')
  try {
    const requested = readRecipe(values, formatsOf(output)?.[0])
    if (requested.format) checkName(output, requested.format)
    if (await fileInfo(output))
      throw invalidInput('The output file exists already. Choose a new name.')
    // The recipe names the dataset.
    const selection = await inspectionOptions(values, signal)
    const { dataset: _dataset, page: _page, ...settings } = selection
    const { commandPage } = await import('../cli/pdf.ts')
    const source = commandInput(input)
    const page = await commandPage(
      source,
      selection,
      values.fonts,
      undefined,
      requested.region || requested.height ? undefined : requested.width,
    )
    const file = page?.drawn ?? source
    const { page: _number, ...drawn } = requested
    const { reader: _reader, ...rest } = settings
    const recipe = page ? drawn : requested
    const options = page ? rest : settings
    if (recipe.format && !isPictureFormat(recipe.format)) {
      const facts = await convertToDisk(file, output, recipe, options)
      return { schemaVersion: 1, output, ...facts }
    }
    const { bytes, ...facts } = await convert(file, recipe, options)
    checkName(output, facts.mimeType.slice('image/'.length))
    await writeNewFiles([{ path: output, data: bytes }], signal)
    return { schemaVersion: 1, output, ...facts }
  } catch (error) {
    if (error instanceof ChoiceError) {
      const { code, choices, suggested } = error
      return {
        schemaVersion: 1,
        status: 'choice-needed',
        code,
        message: flagMessage(error.message),
        choices,
        ...(suggested ? { suggested } : {}),
      }
    }
    const choice = readerChoice(error)
    if (choice) return choice
    if (error instanceof ImageError) throw new ImageError(error.code, flagMessage(error.message))
    throw error
  }
}
