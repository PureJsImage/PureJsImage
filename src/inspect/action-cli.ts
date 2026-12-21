import { parseArgs } from 'node:util'
import { invalidInput } from '../errors.ts'
import type { ScientificPalette } from '../scientific/palettes.ts'
import { indexArgument, inputArgument, inspectionOptions } from './cli.ts'
import { extract, InspectionError, preview, readPoint } from './node.ts'
import { writeNewFiles } from './output.ts'
import type { SelectionOptions } from './selection.ts'

const string = { type: 'string' } as const
const options = {
  input: string,
  output: string,
  reader: string,
  limits: string,
  dataset: string,
  level: string,
  frame: string,
  channel: string,
  axes: string,
  at: { type: 'string', multiple: true },
  region: string,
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

function argumentsFor(args: string[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true, tokens: true })
  } catch {
    throw invalidInput('Invalid command-line flags. Use --help.')
  }
}

function pair(value: string, label: string) {
  const [a, b, ...extra] = value.split(',')
  if (!a?.trim() || !b?.trim() || extra.length)
    throw invalidInput(`Use two comma-separated values for --${label}`)
  return [a, b] as const
}

function region(value: string) {
  const [x, y, width, height, ...rest] = value.split(',').map((n) => indexArgument(n, '--region'))
  if (x === undefined || y === undefined || !width || !height || rest.length)
    throw invalidInput('Use --region X,Y,WIDTH,HEIGHT')
  return { x, y, width, height }
}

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
  const [low, high] = pair(value, 'range')
  return [Number(low), Number(high)] as const
}

function at(values: readonly string[]) {
  const entries = new Map<string, number>()
  for (const value of values) {
    const [axis, index, ...rest] = value.split('=')
    if (
      !axis ||
      index === undefined ||
      entries.has(axis) ||
      rest.length ||
      !/^[a-z][a-z0-9-]{0,63}$/iu.test(axis)
    )
      throw invalidInput('Use --at AXIS=INDEX once per fixed axis')
    entries.set(axis, indexArgument(index, '--at'))
  }
  return Object.fromEntries(entries)
}

export async function selectionCommand(
  action: 'preview' | 'extract',
  args: string[],
  signal: AbortSignal,
) {
  const { positionals, tokens, values } = argumentsFor(args)
  if (positionals.length > 1) throw invalidInput('Supply one input')
  const path = inputArgument(positionals[0], values.input)
  const accepted = new Set([
    'input',
    'output',
    'reader',
    'limits',
    'dataset',
    'axes',
    'level',
    'channel',
    'frame',
    'region',
  ])
  if (action === 'extract') accepted.add('point')
  else {
    for (const key of ['width', 'height', 'quality', 'palette', 'range', 'contact-sheet'])
      accepted.add(key)
    if (values['contact-sheet']) {
      accepted.add('axis')
      accepted.add('count')
    }
  }
  for (const token of tokens) {
    if (token.kind === 'option' && token.name !== 'at' && !accepted.delete(token.name))
      throw invalidInput(`Unexpected or duplicate --${token.name}`)
  }
  const selection: SelectionOptions = {
    ...(await inspectionOptions(values, signal)),
    ...(values.axes !== undefined ? { axes: pair(values.axes, 'axes') } : {}),
    ...(values.at ? { at: at(values.at) } : {}),
    ...(values.level !== undefined ? { level: indexArgument(values.level, '--level') } : {}),
    ...(values.frame !== undefined ? { frame: indexArgument(values.frame, '--frame') } : {}),
    ...(values.channel !== undefined
      ? { channel: indexArgument(values.channel, '--channel') }
      : {}),
    ...(values.region !== undefined ? { region: region(values.region) } : {}),
  }
  const output = values.output
  try {
    if (values.point !== undefined) {
      if (output !== undefined || values.region !== undefined)
        throw invalidInput('Use --point without --output or --region')
      const [x, y] = pair(values.point, 'point')
      return await readPoint(path, {
        ...selection,
        x: indexArgument(x, '--point'),
        y: indexArgument(y, '--point'),
      })
    }
    if (!output || output.length > 1024) throw invalidInput('Supply a short --output path')
    if (action === 'extract') {
      if (!/\.npy$/iu.test(output)) throw invalidInput('Choose a new .npy file')
      const { npy, sidecar, ...result } = await extract(path, selection)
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
    const { bytes, ...result } = await preview(path, {
      ...selection,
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
    if (error instanceof InspectionError) return error.inspection
    throw error
  }
}
