import { commandArguments, onceEach } from '../cli/arguments.ts'
import { invalidInput } from '../errors.ts'
import type { ScientificPalette } from '../scientific/palettes.ts'
import {
  cliReport,
  commandInput,
  indexArgument,
  inputArgument,
  pair,
  readerChoice,
  selectionOptions,
} from './cli.ts'
import { extract, InspectionError, preview, readPoint } from './node.ts'
import { writeNewFiles } from './output.ts'

const string = { type: 'string' } as const
const options = {
  input: string,
  output: string,
  reader: string,
  limits: string,
  fonts: string,
  page: string,
  dataset: string,
  level: string,
  frame: string,
  channel: string,
  axes: string,
  at: { type: 'string', multiple: true },
  region: string,
  'tolerant-decoding': string,
  point: string,
  width: string,
  height: string,
  quality: string,
  palette: string,
  range: string,
  'contact-sheet': { type: 'boolean' },
  axis: string,
  count: string,
} as const

const common = [
  ...['input', 'output', 'reader', 'limits', 'page', 'dataset'],
  ...['axes', 'at', 'level', 'channel', 'frame', 'region', 'tolerant-decoding'],
]
const drawing = ['fonts', 'width', 'height', 'quality', 'palette', 'range', 'contact-sheet']
const sheet = ['axis', 'count']

function palette(value: string): ScientificPalette {
  if (
    value === 'grayscale' ||
    value === 'viridis' ||
    value === 'magma' ||
    value === 'plasma' ||
    value === 'inferno'
  )
    return value
  throw invalidInput('Choose grayscale, viridis, magma, plasma or inferno')
}

function displayRange(value: string) {
  if (value === 'auto') return value
  const [low, high] = pair(value, 'range')
  return [Number(low), Number(high)] as const
}

export async function selectionCommand(
  action: 'preview' | 'extract',
  args: string[],
  signal: AbortSignal,
) {
  const accepted = action === 'extract' ? [...common, 'point'] : [...common, ...drawing]
  const { positionals, tokens, values } = commandArguments(action, args, options, accepted)
  onceEach(tokens)
  for (const token of tokens) {
    if (token.kind !== 'option' || accepted.includes(token.name)) continue
    if (action === 'preview' && sheet.includes(token.name)) {
      if (values['contact-sheet']) continue
      throw invalidInput(`Use --${token.name} with --contact-sheet.`)
    }
    throw invalidInput(`${action} does not take --${token.name}.`)
  }
  if (positionals.length > 1) throw invalidInput('Supply one input')
  const input = commandInput(inputArgument(positionals[0], values.input))
  const selection = await selectionOptions(values, signal)
  const output = values.output
  try {
    if (values.point !== undefined) {
      if (output !== undefined || values.region !== undefined)
        throw invalidInput('Use --point without --output or --region')
      const [x, y] = pair(values.point, 'point')
      return await readPoint(input, {
        ...selection,
        x: indexArgument(x, '--point'),
        y: indexArgument(y, '--point'),
      })
    }
    if (!output || output.length > 1024) throw invalidInput('Supply a short --output path')
    if (action === 'extract') {
      if (!/\.npy$/iu.test(output)) throw invalidInput('Choose a new .npy file')
      const { npy, sidecar, ...result } = await extract(input, selection)
      const json = `${output}.json`
      await writeNewFiles(
        [
          { path: json, data: sidecar },
          { path: output, data: npy },
        ],
        signal,
      )
      return { ...result, output, sidecar: json, byteLength: npy.length }
    }
    if (!/\.(?:png|jpe?g)$/iu.test(output)) throw invalidInput('Choose a new .png or .jpg file')
    const { commandPage } = await import('../cli/pdf.ts')
    const page = await commandPage(input, selection, values.fonts)
    const { page: _page, reader: _reader, ...rest } = selection
    const { bytes, ...result } = await preview(page?.drawn ?? input, {
      ...(page ? rest : selection),
      format: /\.png$/iu.test(output) ? 'png' : 'jpeg',
      ...(values.width !== undefined ? { width: indexArgument(values.width, '--width') } : {}),
      ...(values.height !== undefined ? { height: indexArgument(values.height, '--height') } : {}),
      ...(values.quality !== undefined
        ? { quality: indexArgument(values.quality, '--quality') }
        : {}),
      ...(values.palette !== undefined ? { palette: palette(values.palette) } : {}),
      ...(values.range !== undefined ? { range: displayRange(values.range) } : {}),
      ...(values['contact-sheet']
        ? {
            contactSheet: {
              ...(values.axis !== undefined ? { axis: values.axis } : {}),
              ...(values.count !== undefined
                ? { count: indexArgument(values.count, '--count') }
                : {}),
            },
          }
        : {}),
    })
    await writeNewFiles([{ path: output, data: bytes }], signal)
    return { ...result, output, byteLength: bytes.length }
  } catch (error) {
    if (error instanceof InspectionError) return cliReport(error.inspection)
    const choice = readerChoice(error)
    if (choice) return choice
    throw error
  }
}
