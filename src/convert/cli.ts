import { parseArgs } from 'node:util'
import { ImageError, invalidInput } from '../errors.ts'
import {
  atArgument,
  cliMessage,
  commandInput,
  indexArgument,
  inspectionOptions,
  pair,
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
  dataset: string,
  axes: string,
  at: { type: 'string', multiple: true },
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

// Formats that a file name stands for, the first one when no --format is given. Longer names win.
const endings: Readonly<Record<string, readonly string[]>> = {
  '.ome.tif': ['ome-tiff'],
  '.ome.tiff': ['ome-tiff'],
  '.zarr': ['ome-zarr'],
  '.zarr.zip': ['ome-zarr'],
  '.ozx': ['ome-zarr'],
  '.jpg': ['jpeg'],
  '.jpeg': ['jpeg'],
  '.png': ['png'],
  '.webp': ['webp'],
  '.avif': ['avif'],
  '.gif': ['gif'],
  '.npy': ['npy'],
  '.tif': ['tiff', 'cog', 'ome-tiff'],
  '.tiff': ['tiff', 'cog', 'ome-tiff'],
}
const endingOf = (name: string) =>
  Object.keys(endings).find((ending) => name.toLowerCase().endsWith(ending))
const formatsOf = (name: string) => endings[endingOf(name) ?? '']

const numbers = {
  dataset: 'dataset',
  channel: 'channel',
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

function argumentsFor(args: string[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true, tokens: true })
  } catch {
    throw invalidInput('Invalid command-line flags. Use --help.')
  }
}

function readRecipe(
  { reader: _reader, limits: _limits, ...values }: ReturnType<typeof argumentsFor>['values'],
  named: string | undefined,
): ConvertRecipe {
  const fields: Record<string, unknown> = {}
  for (const [flag, field] of Object.entries(numbers)) {
    const value = values[flag as keyof typeof numbers]
    if (value !== undefined) fields[field] = indexArgument(value, `--${flag}`)
  }
  const { axes, at, region, range, accept } = values
  for (const field of ['palette', 'background', 'fit', 'lossless', 'choose'] as const)
    fields[field] = values[field]
  if (axes !== undefined) fields.axes = pair(axes, 'axes')
  if (at) fields.at = atArgument(at)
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
  const ending = endingOf(output)
  if (ending && !endings[ending]?.includes(format))
    throw invalidInput(
      `The output is ${formatName(format)}, but its name ends in ${ending}. Choose a name that fits.`,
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
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== 'option' || token.name === 'at') continue
    if (seen.has(token.name)) throw invalidInput(`Duplicate --${token.name}`)
    seen.add(token.name)
  }
  const [input, output, ...more] = positionals
  if (!input || !output || more.length)
    throw invalidInput('Use purejsimage convert INPUT OUTPUT [options].')
  if (output.length > 1024) throw invalidInput('Choose a shorter output name.')
  try {
    const recipe = readRecipe(values, formatsOf(output)?.[0])
    if (recipe.format) checkName(output, recipe.format)
    if (await fileInfo(output))
      throw invalidInput('The output file exists already. Choose a new name.')
    // The recipe names the dataset.
    const { dataset: _dataset, ...flags } = values
    const options = await inspectionOptions(flags, signal)
    if (recipe.format && !isPictureFormat(recipe.format)) {
      const file = commandInput(input)
      const { program: _program, ...facts } = await convertToDisk(file, output, recipe, options)
      return { schemaVersion: 1, output, ...facts }
    }
    const {
      bytes,
      program: _program,
      ...facts
    } = await convert(commandInput(input), recipe, options)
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
    if (error instanceof ImageError) throw new ImageError(error.code, flagMessage(error.message))
    throw error
  }
}
