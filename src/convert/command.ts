import { commandArguments, onceEach } from '../cli/arguments.ts'
import { checkName, endings, formatsOf } from '../cli/endings.ts'
import type { CommandHost } from '../cli/host.ts'
import { drawnPage } from '../cli/page.ts'
import { ImageError, invalidInput } from '../errors.ts'
import {
  atArgument,
  channelArgument,
  cliMessage,
  indexArgument,
  pair,
  readerChoice,
  regionArgument,
  sourceOptions,
  toleranceArgument,
} from '../inspect/flags.ts'
import { ChoiceError } from './choice-error.ts'
import { type ConvertRecipe, checkRecipe, isPictureFormat } from './recipe.ts'

const string = { type: 'string' } as const
export const convertFlags = {
  'max-managed-bytes': string,
  explain: { type: 'boolean' },
  describe: { type: 'boolean' },
  verify: { type: 'boolean' },
  metadata: string,
  color: string,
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
  'tolerant-decoding': string,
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
/** Recipe errors quote fields. Budget errors also name the limits in plain text. */
const flagMessage = (message: string) =>
  cliMessage(message)
    .replace(/"([a-zA-Z0-9]+)"/gu, (quoted, name: string) => {
      const flag = name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)
      return Object.hasOwn(convertFlags, flag) ? `--${flag}` : quoted
    })
    .replace(/\bmaxManagedBytes\b/gu, '--max-managed-bytes')
    .replace(
      'With fit "inside", maxBytes or maxBase64Bytes',
      'With --fit inside, --max-bytes or --max-base64-bytes',
    )

const argumentsFor = (args: readonly string[]) => commandArguments('convert', args, convertFlags)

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
  const tolerance = values['tolerant-decoding']
  if (tolerance !== undefined) fields.tolerantDecoding = toleranceArgument(tolerance)
  if (channel !== undefined) fields.channel = channelArgument(channel)
  for (const field of [
    'kind',
    'stored',
    'palette',
    'background',
    'metadata',
    'color',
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

/** `purejsimage convert INPUT OUTPUT [options]`. A needed choice is a result, not an error. */
export async function convertWith<File>(
  host: CommandHost<File>,
  args: readonly string[],
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const { positionals, tokens, values } = argumentsFor(args)
  onceEach(tokens)
  const [input, output, ...more] = positionals
  if (!input || !output || more.length)
    throw invalidInput('Use purejsimage convert INPUT OUTPUT [options].')
  if (output.length > 1024) throw invalidInput('Choose a shorter output name.')
  const budget = values['max-managed-bytes']
  const maxManagedBytes =
    budget === undefined ? undefined : indexArgument(budget, '--max-managed-bytes')
  if (maxManagedBytes === 0) throw invalidInput('Use at least 1 for --max-managed-bytes.')
  try {
    const requested = readRecipe(values, formatsOf(output)?.[0])
    if (requested.format) checkName(output, requested.format)
    if (values.verify && maxManagedBytes !== undefined)
      throw invalidInput('Use --verify without --max-managed-bytes. A sink cannot be verified.')
    if (values.verify && requested.format === 'ome-zarr' && !/\.(?:zip|ozx)$/iu.test(output))
      throw invalidInput('Use a .zarr.zip file with --verify. A folder cannot be verified.')
    if ((await host.present(output)) !== 'nothing')
      throw invalidInput(`The output file exists already. Choose a new name for "${output}".`)
    // The recipe names the dataset.
    const selection = sourceOptions(values, signal, await host.limits(values.limits, signal))
    const { dataset: _dataset, page: _page, ...sourceSettings } = selection
    const settings = {
      ...sourceSettings,
      ...(values.describe && { describe: true }),
      ...(values.verify && { verify: true }),
    }
    const planning = values.explain || maxManagedBytes !== undefined
    if (planning && !host.explainConvert)
      throw invalidInput('Use the Node command line for --explain or --max-managed-bytes.')
    const source = await host.open(input, signal)
    // Drawing a PDF page before convert would decode pixels outside the plan.
    if (
      planning &&
      selection.dataset === undefined &&
      (selection.page !== undefined || host.isPdf(source))
    ) {
      throw new ImageError('UNSUPPORTED_OPERATION', 'The plan cannot include drawing a PDF page.', {
        details: {
          stage: 'plan',
          bytesWritten: 0,
          ...(maxManagedBytes !== undefined && {
            limit: 'maxManagedBytes',
            allowed: maxManagedBytes,
            unit: 'bytes',
          }),
        },
      })
    }
    if (values.explain && host.explainConvert) {
      const plan = await host.explainConvert(source, requested, {
        ...settings,
        ...(maxManagedBytes !== undefined && { maxManagedBytes, destination: 'sink' }),
      })
      return { schemaVersion: 1, output, plan }
    }
    const page = await drawnPage(
      host,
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
    if (
      maxManagedBytes !== undefined ||
      (!values.verify && recipe.format && !isPictureFormat(recipe.format))
    ) {
      const facts = await host.convertTo(
        output,
        file,
        recipe,
        maxManagedBytes === undefined ? options : { ...options, maxManagedBytes },
      )
      return { schemaVersion: 1, output, ...facts }
    }
    const { bytes, ...facts } = await host.convert(file, recipe, options)
    if (!recipe.format || isPictureFormat(recipe.format))
      checkName(output, facts.mimeType.slice('image/'.length))
    await host.write(output, bytes, false, signal)
    return { schemaVersion: 1, output, ...facts }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ImageError) {
      const message = flagMessage(error.message)
      if (message !== error.message) error.message = message
    }
    if (error instanceof ChoiceError) {
      const { code, choices, suggested } = error
      return {
        schemaVersion: 1,
        status: 'choice-needed',
        code,
        message: error.message,
        choices,
        ...(suggested ? { suggested } : {}),
      }
    }
    const choice = readerChoice(error)
    if (choice) return choice
    throw error
  }
}
