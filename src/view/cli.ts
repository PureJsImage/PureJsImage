import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { OpenChoiceError } from '../blocks/choice.ts'
import { StepError } from '../blocks/definitions.ts'
import { commandArguments, onceEach } from '../cli/arguments.ts'
import { formatsOf } from '../cli/files.ts'
import { ImageError, invalidInput } from '../errors.ts'
import {
  cliMessage,
  commandInput,
  indexArgument,
  isHttpInput,
  pair,
  readerChoice,
  selectionOptions,
} from '../inspect/cli.ts'
import { fileInfo } from '../inspect/node-input.ts'
import { replaceManaged, writeNewFiles } from '../inspect/output.ts'
import { quoted } from '../inspect/pdf-hint.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import { nodeInput } from './node.ts'
import { type OpenViewOptions, Viewer, type ViewPicture } from './open-view.ts'

const string = { type: 'string' } as const
/** Flags that say which image of the file to read. They belong to the next command too. */
const selection = {
  fonts: string,
  page: string,
  dataset: string,
  axes: string,
  at: { type: 'string', multiple: true },
  channel: string,
  frame: string,
  component: string,
  kind: string,
  stored: { type: 'boolean' },
  reader: string,
  limits: string,
} as const
const looks = {
  for: string,
  'max-edge': string,
  'max-tokens': string,
  range: string,
  background: string,
} as const
const options = {
  zoom: string,
  ...selection,
  ...looks,
  output: string,
  overwrite: { type: 'boolean' },
} as const
type Values = ReturnType<typeof argumentsOf>['values']

const argumentsOf = (args: string[]) => commandArguments('view', args, options)

/** A model writes 812.5 or a part that reaches over the edge, so any numbers are taken. */
function zoomOf(text: string) {
  const values = text.split(',')
  const [x = Number.NaN, y = 0, width = 0, height = 0, ...rest] = values.map(Number)
  const whole = [x, y, width, height].every(Number.isFinite) && !rest.length
  if (!whole || values.some((value) => !value.trim()) || width <= 0 || height <= 0)
    throw invalidInput(
      'Use --zoom X,Y,WIDTH,HEIGHT in pixels of the file, such as --zoom 2100,900,800,600.',
    )
  return { x, y, width, height }
}

const kinds = ['values', 'color', 'mask', 'labels'] as const

async function viewOptions(values: Values, name: string, signal: AbortSignal) {
  const { kind, stored, background, range } = values
  const known = kinds.find((item) => item === kind)
  if (kind !== undefined && !known) throw invalidInput(`Set --kind to ${kinds.join(', ')}.`)
  const auto = range === 'auto'
  const [low, high] = range === undefined || auto ? [] : pair(range, 'range').map(Number)
  const {
    region: _region,
    level: _level,
    ...select
  }: SelectionOptions = await selectionOptions(values, signal)
  const made: OpenViewOptions = {
    ...select,
    name,
    ...(known ? { kind: known } : {}),
    ...(stored ? { stored } : {}),
    ...(values.component === undefined
      ? {}
      : { component: indexArgument(values.component, '--component') }),
    ...(values.for === undefined ? {} : { for: values.for }),
    ...(values['max-edge'] === undefined
      ? {}
      : { maxEdge: indexArgument(values['max-edge'], '--max-edge') }),
    ...(values['max-tokens'] === undefined
      ? {}
      : { maxTokens: indexArgument(values['max-tokens'], '--max-tokens') }),
    ...(auto ? { range } : {}),
    ...(low === undefined || high === undefined ? {} : { range: [low, high] as const }),
    ...(background === undefined ? {} : { background }),
  }
  return made
}

/** The last part of a path or URL. */
function nameOf(file: string) {
  if (!isHttpInput(file)) return basename(file)
  const { pathname, hostname } = new URL(file)
  return decodeURIComponent(basename(pathname)) || hostname
}

/** `plan-view.png`, or `stack-view-z3-2100-900-800-600.jpg` for a part of one plane. */
function outputName(file: string, values: Values, { mimeType }: ViewPicture) {
  const stem = file.replace(/\.[a-z0-9]{1,8}$/iu, '').replace(/[^\p{L}\p{N}._-]+/gu, '-') || 'image'
  const zoom = values.zoom?.split(',').map((part) => String(Math.round(Number(part))))
  const parts = [
    ...(values.page ? [`p${values.page}`] : []),
    ...(values.dataset ? [`d${values.dataset}`] : []),
    ...(values.at ?? []).map((text) => text.replace('=', '')),
    ...(values.channel ? [`c${values.channel}`] : []),
    ...(values.frame ? [`f${values.frame}`] : []),
    ...(values.component ? [`v${values.component}`] : []),
    ...(zoom ?? []),
  ]
  return `${[stem.slice(0, 100), 'view', ...parts].join('-')}.${mimeType === 'image/png' ? 'png' : 'jpg'}`
}

function formatOf(output: string) {
  const [format] = formatsOf(output) ?? []
  if (format === 'png' || format === 'jpeg') return format
  throw invalidInput(`Models take PNG and JPEG here. End the name "${output}" in .png or .jpg.`)
}

/** The next command, with every flag that this one had and the range that it found. */
function commandFor(file: string, values: Values, more: Readonly<Record<string, string>> = {}) {
  const flags = Object.keys({ ...selection, ...looks }).flatMap((name) => {
    const value = more[name] ?? values[name as keyof typeof selection | keyof typeof looks]
    if (value === undefined || value === false) return []
    if (value === true) return [`--${name}`]
    // A value that starts with a minus sign needs the equals sign.
    return [value]
      .flat()
      .map((text) => `--${name}${text.startsWith('-') ? '=' : ' '}${quoted(text)}`)
  })
  return ['npx purejsimage view', quoted(file), ...flags].join(' ')
}

async function write(path: string, data: Uint8Array, overwrite: boolean, signal: AbortSignal) {
  if (path.length > 1024) throw invalidInput('Choose a shorter output name.')
  const known = await fileInfo(path)
  if (!known) return writeNewFiles([{ path, data }], signal)
  if (known.isFile() && known.size === BigInt(data.length)) {
    if (Buffer.compare(await readFile(path), data) === 0) return
  }
  if (!overwrite)
    throw invalidInput(
      `"${path}" exists already and holds something else. Add --overwrite to replace it, or --output NEW_NAME.`,
    )
  await replaceManaged(path, data, signal)
}

/** A choice that the file leaves open, with a command that works. */
function choiceOf(error: unknown, file: string, values: Values) {
  if (error instanceof OpenChoiceError) {
    const { code, message, choices, suggested } = error
    const { dataset, axes, at, channel, frame } = suggested.open ?? {}
    const flags = {
      ...(dataset === undefined ? {} : { dataset: String(dataset) }),
      ...(axes ? { axes: axes.join(',') } : {}),
      ...(channel === undefined ? {} : { channel: String(channel) }),
      ...(frame === undefined ? {} : { frame: String(frame) }),
    }
    const chosen = { ...values, at: Object.entries(at ?? {}).map(([axis, i]) => `${axis}=${i}`) }
    return {
      schemaVersion: 1,
      status: 'choice-needed' as const,
      code,
      message: cliMessage(message),
      choices,
      suggested: commandFor(file, chosen, flags),
    }
  }
  const choice = readerChoice(error)
  if (choice) return { ...choice, suggested: `npx purejsimage inspect ${quoted(file)}` }
  if (
    error instanceof StepError ||
    (error instanceof ImageError && error.constructor === ImageError)
  )
    throw new ImageError(error.code, flagMessage(error.message))
  throw error
}

/** Messages name options. Show them as flags. */
const flagMessage = (message: string) =>
  cliMessage(
    message
      .replace(/"at", such as \{ "([\w-]+)": (\d+) \}/gu, '--at $1=$2')
      .replace(/"range" to \[(\S+), (\S+)\]/gu, '--range $1,$2')
      .replaceAll('"range" to "auto"', '--range auto'),
  )
    .replace(/"(for|range|background|frame|channel|component|page|dataset)"/gu, '--$1')
    .replaceAll('"maxEdge"', '--max-edge')
    .replaceAll('"maxTokens"', '--max-tokens')

/** `purejsimage view FILE [--zoom X,Y,W,H]`: a picture for a model, and how to read it. */
export async function viewCommand(args: string[], signal: AbortSignal) {
  const { positionals, tokens, values } = argumentsOf(args)
  onceEach(tokens)
  const [file, ...more] = positionals
  if (!file || more.length)
    throw invalidInput('Use purejsimage view FILE, or purejsimage view FILE --zoom X,Y,W,H.')
  const zoom = values.zoom === undefined ? undefined : zoomOf(values.zoom)
  const format = values.output === undefined ? undefined : formatOf(values.output)
  const name = nameOf(file)
  try {
    const options = await viewOptions(values, name, signal)
    const source = commandInput(file)
    const { commandPage } = await import('../cli/pdf.ts')
    const page = await commandPage(source, options, values.fonts, { zoom, size: options })
    const { page: _page, reader: _reader, ...rest } = options
    const input = nodeInput(page?.drawn ?? source)
    const viewer = await Viewer.open(
      input,
      page ? { ...rest, name: `${name} page ${page.number}` } : options,
      false,
    )
    try {
      const picture = await viewer.picture(page?.detail ? undefined : zoom, format)
      const output = values.output ?? outputName(name, values, picture)
      await write(output, picture.bytes, values.overwrite === true, signal)
      const facts = report(file, output, picture, viewer, values)
      if (!page) return facts
      facts.zoomHelp =
        'Use x,y,width,height from text --json or the page grid in fileSize. Small parts are drawn again at a larger scale.'
      if (!page.detail) {
        facts.hidden =
          'Letters smaller than about 7 pixels are not readable at this size. Zoom draws a part again at a larger scale.'
        return facts
      }
      const { grid, area, times } = page.detail
      const position = {
        x: `${area.x} + floor((px + 0.5) / ${times})`,
        y: `${area.y} + floor((py + 0.5) / ${times})`,
      }
      return {
        ...facts,
        fileSize: grid,
        region: area,
        position,
        hidden: 'Only the requested area is shown. Check notes for drawing differences.',
        shows: `Page ${page.number} of ${name} at ${area.x},${area.y}, drawn at ${times} times the page scale. Note boxes are pixels of this picture.`,
      }
    } finally {
      await viewer.close()
    }
  } catch (error) {
    return choiceOf(error, file, values)
  }
}

/** Everything that somebody needs who has never seen this command. */
function report(
  file: string,
  output: string,
  picture: ViewPicture,
  viewer: Viewer,
  values: Values,
) {
  const { width, height, position, range, unit, background, shows, hidden, region, tokens } =
    picture
  const { fullSizeEdge, stored, notes, grid } = viewer
  const [first] = position
  const name = nameOf(file)
  const kept = {
    ...(viewer.range ? { range: viewer.range.join(',') } : {}),
    ...(background ? { background } : {}),
  }
  const strips = position.length > 1
  return {
    schemaVersion: 1,
    picture: output,
    pictureSize: { width, height },
    shows,
    hidden: flagMessage(hidden),
    position: strips ? position : first,
    positionHelp: `px and py are a pixel of ${basename(output)}, counted from 0 at its top left corner. x and y are the same place in ${name}, in pixels of the file.${strips ? ' Take the line with the strip that holds the pixel.' : ''}`,
    ...(stored
      ? {
          storedPosition: stored,
          storedPositionHelp: `x and y above count pixels of the upright photo, as viewers show it. Only a program that ignores the EXIF orientation needs this other position.`,
        }
      : {}),
    fileSize: { width: grid.width, height: grid.height },
    region,
    ...(range ? { range } : {}),
    ...(unit ? { unit } : {}),
    ...(background ? { background } : {}),
    zoom: `${commandFor(file, values, kept)} --zoom X,Y,WIDTH,HEIGHT`,
    zoomHelp: `Shows a part. X,Y is its top left corner. All four numbers are pixels of ${name}. A part of up to ${fullSizeEdge} x ${fullSizeEdge} pixels comes at full size.`,
    tokens,
    tokensHelp: `An estimate of what the picture costs a ${values.for ?? 'Claude'} model.`,
    ...(notes.length ? { notes } : {}),
  }
}
