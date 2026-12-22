import { extname } from 'node:path'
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
import { writeNewFiles } from '../inspect/output.ts'
import { ChoiceError, type ConvertRecipe, convert } from './node.ts'
import { checkRecipe } from './recipe.ts'
import { formatName } from './report.ts'

const string = { type: 'string' } as const
const options = {
  reader: string,
  limits: string,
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

// Formats that a file name stands for, the first one when no --format is given.
const extensions: Readonly<Record<string, readonly string[]>> = {
  '.jpg': ['jpeg'],
  '.jpeg': ['jpeg'],
  '.png': ['png'],
  '.webp': ['webp'],
  '.avif': ['avif'],
  '.gif': ['gif'],
  '.npy': ['npy'],
  '.tif': ['tiff', 'cog'],
  '.tiff': ['tiff', 'cog'],
}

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
  if (at) {
    const whole = (value: string) => value.endsWith('=all')
    const colors = at.filter(whole).map((value) => [value.slice(0, -'=all'.length), 'all'])
    fields.at = {
      ...atArgument(at.filter((value) => !whole(value))),
      ...Object.fromEntries(colors),
    }
  }
  if (region !== undefined) fields.region = regionArgument(region)
  if (range !== undefined)
    fields.range = range === 'auto' ? range : pair(range, 'range').map(Number)
  if (accept !== undefined) fields.accept = accept.split(',').map((name) => name.trim())
  fields.format = values.format ?? (accept === undefined ? named : undefined)
  if (fields.format === undefined && accept === undefined)
    throw invalidInput(
      `Set --format, or end the output name in ${Object.keys(extensions).join(', ')}.`,
    )
  return checkRecipe(fields)
}

function checkName(output: string, format: string) {
  const named = extensions[extname(output).toLowerCase()]
  if (named && !named.includes(format))
    throw invalidInput(
      `The output is ${formatName(format)}, but its name ends in ${extname(output)}. Choose a name that fits.`,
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
    const recipe = readRecipe(values, extensions[extname(output).toLowerCase()]?.[0])
    if (recipe.format) checkName(output, recipe.format)
    if (await fileInfo(output))
      throw invalidInput('The output file exists already. Choose a new name.')
    const {
      bytes,
      program: _program,
      ...facts
    } = await convert(commandInput(input), recipe, await inspectionOptions(values, signal))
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
