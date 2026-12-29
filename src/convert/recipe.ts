import { type ImageCodec, sourceFacts } from '../codec.ts'
import { type ImageError, invalidInput } from '../errors.ts'
import { checkedTolerance } from '../input-keys.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import type { CropOptions } from '../pipeline.ts'
import { holdsPlanes, sampleFormatHint, sampleTypes } from '../programs/planes.ts'
import type {
  Output,
  OutputFormat,
  OutputOptions,
  PictureFormat,
  Program,
} from '../programs/types.ts'
import type { ImageSink } from '../sink.ts'
import type { EntrySink } from '../writers/entries.ts'

export type ConvertFit = 'inside' | 'cover' | 'contain' | 'fill'

/** One flat object with a fixed order: select, turn upright, crop, resize, show as colors, write. */
export interface ConvertRecipe extends OutputOptions {
  readonly version?: 1
  readonly metadata?: 'none' | 'basic'
  readonly color?: 'srgb' | 'keep'
  /** Zero-based index of the image in the file, as `inspect` lists it. */
  readonly dataset?: number
  /** One-based PDF scan. */
  readonly page?: number
  /** The axes that run across and down. */
  readonly axes?: readonly [string, string]
  /** One index for each other axis. `all` for the colors, or for every plane of an OME file. */
  readonly at?: Readonly<Record<string, number | 'all'>>
  /**
   * The picture is in color. With `all` in `at`, the positions along that axis are red, green and blue,
   * and perhaps opacity.
   */
  readonly kind?: 'color'
  /** Use the numbers that the file stores, not the values that they stand for. */
  readonly stored?: boolean
  readonly channel?: number | string
  /** One value of a pixel that holds several, such as the real part of a complex number. */
  readonly component?: number
  readonly frame?: number
  /** `partial` shows the readable part of a damaged JPEG. `false` also refuses what is repaired. */
  readonly tolerantDecoding?: boolean | 'partial' | undefined
  /** Upright, full-resolution pixels. */
  readonly region?: Readonly<CropOptions>
  /** The largest output size. Nothing is enlarged. */
  readonly width?: number
  readonly height?: number
  readonly maxPixels?: number
  /** Applies when both sides are set. `cover` crops from the center. Default `inside`. */
  readonly fit?: ConvertFit
  /** `#rrggbb` fills transparency and gaps. Use `transparent` for clear contain padding instead of white. */
  readonly background?: string
  /** `suggested` takes the suggested image when the file needs a choice, and reports it. */
  readonly choose?: 'ask' | 'suggested'
}

type Field = keyof ConvertRecipe

const pictures = ['jpeg', 'png', 'webp', 'avif', 'gif'] as const
const formats = [...pictures, ...Object.keys(sampleTypes)]
const fits = ['inside', 'cover', 'contain', 'fill'] as const
const palettes = ['grayscale', 'viridis', 'magma', 'plasma', 'inferno'] as const

export const isPictureFormat = (format: OutputFormat): format is PictureFormat =>
  pictures.some((name) => name === format)

/** Encoders that take a quality, with the quality they use when none is given. */
export const defaultQuality: Readonly<Partial<Record<OutputFormat, number>>> = {
  jpeg: 80,
  webp: 80,
  avif: 72,
}
const canBeLossless = (format: OutputFormat) =>
  format === 'png' || format === 'webp' || format === 'avif'

// Names that people try first, with the field that does the job.
const otherNames: Readonly<Record<string, string>> = {
  type: 'format',
  mimeType: 'format',
  output: 'format',
  outputFormat: 'format',
  to: 'format',
  formats: 'accept',
  accepts: 'accept',
  maxWidth: 'width',
  w: 'width',
  maxHeight: 'height',
  h: 'height',
  resize: 'width" and "height',
  size: 'width", "height" or "maxBytes',
  mode: 'fit',
  crop: 'region',
  roi: 'region',
  rect: 'region',
  bbox: 'region',
  extract: 'region',
  index: 'dataset',
  image: 'dataset',
  z: 'at',
  t: 'at',
  time: 'at',
  slice: 'at',
  raw: 'stored',
  plane: 'at',
  band: 'channel',
  colormap: 'palette',
  colorMap: 'palette',
  cmap: 'palette',
  lut: 'palette',
  window: 'range',
  contrast: 'range',
  min: 'range',
  max: 'range',
  backgroundColor: 'background',
  bg: 'background',
  fill: 'background',
  q: 'quality',
  maxSize: 'maxBytes',
  maxFileSize: 'maxBytes',
  fileSize: 'maxBytes',
  targetSize: 'maxBytes',
  base64: 'maxBase64Bytes',
}
const explained: Readonly<Record<string, string>> = {
  level: 'There is no "level". The stored copy is chosen from the output size and reported.',
  as: 'There is no "as". Pictures are shown as stored. Set "range" to show a file as measured values.',
  rotate: 'There is no "rotate". Photos are turned upright from their metadata.',
  autoOrient: 'There is no "autoOrient". Photos are always turned upright.',
  withoutEnlargement: 'There is no "withoutEnlargement". Nothing is enlarged.',
}
export const sourceOptions = ['name', 'companions', 'reader', 'limits', 'signal'] as const
export const singleOptions = [...sourceOptions, 'codecs', 'sink', 'maxManagedBytes']
export const optionNames = [
  ...sourceOptions,
  'codecs',
  'describe',
  'verify',
  'inputBytes',
  'memoryBudget',
  'maxManagedBytes',
]

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(', ')
const show = (value: unknown) => {
  const text = typeof value === 'string' ? `"${value}"` : String(value)
  return text.length > 40 ? `${text.slice(0, 40)}...` : text
}

function wholeNumber(field: string, value: unknown, minimum: number, maximum?: number) {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    (maximum !== undefined && value > maximum)
  )
    throw invalidInput(
      `"${field}" is ${show(value)}. Use a whole number ${
        maximum === undefined ? `of at least ${minimum}` : `from ${minimum} to ${maximum}`
      }.`,
    )
}

function oneOf(field: string, value: unknown, allowed: readonly string[]) {
  if (typeof value === 'string' && allowed.includes(value)) return
  const plain =
    typeof value === 'string'
      ? sampleFormatHint(
          value
            .toLowerCase()
            .replace(/^(?:image\/|\.)/u, '')
            .replace(/^jpe?g$/u, 'jpeg')
            .replace(/^gr[ae]y$/u, 'grayscale'),
        )
      : ''
  const choices = allowed.includes(plain) ? `"${plain}"` : `one of ${quoted(allowed)}`
  throw invalidInput(`"${field}" is ${show(value)}. Use ${choices}.`)
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Numbers give a minimum, arrays list choices. Other values have a dedicated check.
type Rule = true | number | readonly string[] | ((value: unknown) => void)
const checks: Readonly<Record<Exclude<Field, 'color' | 'metadata'>, Rule>> = {
  version(value) {
    if (value !== 1) throw invalidInput(`Recipe version ${show(value)} is not supported. Use 1.`)
  },
  dataset: 0,
  page: 1,
  axes(value) {
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      !value.every((axis) => typeof axis === 'string' && axis) ||
      value[0] === value[1]
    )
      throw invalidInput('Set "axes" to two different axis names, such as ["x", "y"].')
  },
  at(value) {
    if (!isObject(value))
      throw invalidInput('Set "at" to an index for each axis, such as { "z": 3 }.')
    for (const [axis, index] of Object.entries(value))
      if (index !== 'all') wholeNumber(`at.${axis}`, index, 0)
  },
  kind: ['color'],
  stored: true,
  channel(value) {
    if (typeof value !== 'string' || !value) wholeNumber('channel', value, 0)
  },
  component: 0,
  frame: 0,
  tolerantDecoding: checkedTolerance,
  region(value) {
    if (!isObject(value) || Object.keys(value).sort().join() !== 'height,width,x,y')
      throw invalidInput('Set "region" to { "x", "y", "width", "height" } in upright pixels.')
    wholeNumber('region.x', value.x, 0)
    wholeNumber('region.y', value.y, 0)
    wholeNumber('region.width', value.width, 1)
    wholeNumber('region.height', value.height, 1)
  },
  width: 1,
  height: 1,
  maxPixels: 1,
  fit: fits,
  range(value) {
    if (value === 'auto') return
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      !value.every(Number.isFinite) ||
      value[0] >= value[1]
    )
      throw invalidInput(
        'Set "range" to "auto" or to the values shown as black and white, [0, 850].',
      )
  },
  palette: palettes,
  background(value) {
    if (value === 'transparent') return
    if (typeof value === 'string' && /^#[0-9a-f]{6}$/iu.test(value)) return
    if (typeof value === 'string' && /^#[0-9a-f]{6}00$/iu.test(value))
      throw invalidInput('Use "background": "transparent".')
    throw invalidInput(`"background" is ${show(value)}. Use a color such as "#ffffff".`)
  },
  format: formats,
  accept(value) {
    if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length)
      throw invalidInput('Set "accept" to a list of different formats, such as ["png", "jpeg"].')
    for (const format of value) oneOf('accept', format, pictures)
  },
  quality: (value) => wholeNumber('quality', value, 1, 100),
  lossless: true,
  maxBytes: 1,
  // Three bytes become four characters, so less than four cannot hold anything.
  maxBase64Bytes: 4,
  choose: ['ask', 'suggested'],
}
function uploadRules() {
  const uploadChecks: Readonly<Record<Field, Rule>> = {
    ...checks,
    metadata(value) {
      if (value === 'all')
        throw invalidInput('For all EXIF tags, use keepExif() with createImageLibrary.')
      oneOf('metadata', value, ['none', 'basic'])
    },
    color: ['srgb', 'keep'],
  }
  const uploadNames: Readonly<Record<string, string>> = {
    ...otherNames,
    exif: 'metadata',
    keepExif: 'metadata',
    strip: 'metadata',
    gps: 'metadata',
    icc: 'color',
    profile: 'color',
    colorSpace: 'color',
  }

  return { uploadChecks, uploadNames }
}
let upload: ReturnType<typeof uploadRules> | undefined

function unknownField(
  key: string,
  rules: object,
  aliases: Readonly<Record<string, string>>,
): ImageError {
  const fix = explained[key]
  if (fix) return invalidInput(fix)
  if (key === 'sink' || optionNames.includes(key))
    return invalidInput(`"${key}" is not part of the recipe. Pass it in the third argument.`)
  const names = Object.keys(rules)
  const other = aliases[key] ?? names.find((f) => f.toLowerCase() === key.toLowerCase())
  return invalidInput(
    other
      ? `Unknown recipe field "${key}". Use "${other}".`
      : `Unknown recipe field "${key}". Valid fields: ${names.join(', ')}.`,
  )
}

/** Check a recipe from its text alone. Nothing is opened. Fields set to undefined are left out. */
export function checkRecipe(input: unknown): ConvertRecipe {
  upload ??= uploadRules()
  return checked(input, upload.uploadChecks, upload.uploadNames)
}

/** Blocks and the single-file tools have no policy hooks. */
export function checkOutputRecipe(input: unknown): ConvertRecipe {
  return checked(input, checks, otherNames)
}

function checked(
  input: unknown,
  rules: Readonly<Record<string, Rule>>,
  aliases: Readonly<Record<string, string>>,
): ConvertRecipe {
  if (!isObject(input))
    throw invalidInput('Pass a recipe object, such as { format: "webp", width: 1024 }.')
  const copy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    const rule = rules[key]
    if (!Object.hasOwn(rules, key) || rule === undefined) throw unknownField(key, rules, aliases)
    if (value === undefined) continue
    if (typeof rule === 'number') wholeNumber(key, value, rule)
    else if (typeof rule === 'function') rule(value)
    else if (rule === true) {
      if (typeof value !== 'boolean') throw invalidInput(`Set "${key}" to true or false.`)
    } else oneOf(key, value, rule)
    copy[key] = Array.isArray(value) ? [...value] : isObject(value) ? { ...value } : value
  }
  // Every field was checked above.
  const recipe = copy as ConvertRecipe
  if (recipe.background === 'transparent') {
    const accept = recipe.accept?.filter((name) => name !== 'jpeg')
    if (recipe.format === 'jpeg' || accept?.length === 0)
      throw invalidInput('JPEG has no transparency. Use PNG or WebP.')
    if (accept) copy.accept = accept
  }
  checkCombination(recipe)
  return recipe
}

function checkCombination(recipe: ConvertRecipe) {
  const { format, accept, quality, lossless, fit = 'inside', width, height } = recipe
  const all = Object.values(recipe.at ?? {}).filter((index) => index === 'all').length
  if (recipe.kind ? all > 1 : all > 0 && !holdsPlanes(recipe))
    throw invalidInput(
      'To read an axis as colors, set "kind" to "color" and the position of that axis in "at" to "all".',
    )
  if (format && accept) throw invalidInput('Set "format" or "accept", not both.')
  if (!format && !accept)
    throw invalidInput('Set "format", or set "accept" to the formats that the receiver takes.')
  if (fit !== 'inside' && (width === undefined || height === undefined))
    throw invalidInput(`"fit": "${fit}" needs both "width" and "height".`)
  if (quality !== undefined && lossless)
    throw invalidInput('Set "quality" or "lossless", not both.')
  if (accept) {
    if (lossless && !accept.some(canBeLossless))
      throw invalidInput('"lossless" needs "png", "webp" or "avif" in "accept".')
    return
  }
  if (!format) return
  if (lossless && !canBeLossless(format))
    throw invalidInput(`"${format}" has no "lossless" setting. Use "png", "webp" or "avif".`)
  if (quality !== undefined && defaultQuality[format] === undefined)
    throw invalidInput(`"${format}" has no "quality" setting. Use "jpeg", "webp" or "avif".`)
  if (isPictureFormat(format)) return
  for (const field of ['range', 'palette', 'background', 'maxBytes', 'maxBase64Bytes'] as const)
    if (recipe[field] !== undefined && !(format === 'tiff' && recipe[field] === 'transparent'))
      throw invalidInput(
        `"${format}" keeps the values of the file, so "${field}" has no effect. Use a picture format such as "png".`,
      )
}

/** The size limit of the file in bytes. Base64 text is four characters for each three bytes. */
export function byteLimit({ maxBytes = Infinity, maxBase64Bytes = Infinity }: ConvertRecipe) {
  return Math.min(maxBytes, Math.floor(maxBase64Bytes / 4) * 3)
}

/** One value for each pixel, and maybe an opacity. */
export const isGray = ({
  colorSpace = '',
  channels,
  components,
  chromaSubsampling,
}: PhotoMetadata) =>
  colorSpace !== 'indexed' &&
  (chromaSubsampling === '400' || /gray/iu.test(colorSpace) || (channels ?? components ?? 3) < 3)

// A clear border never fills the picture itself.
export const fillColor = ({ background }: ConvertRecipe) =>
  background === 'transparent' ? undefined : background

export const headerBytes = 2048

/** Gray with more than 8 bits is measured data. As a picture it would come out almost black. */
export const holdsValues = (metadata: PhotoMetadata, codec: ImageCodec) =>
  isGray(metadata) && (metadata.bitDepth ?? 8) > 8 && !codec[sourceFacts]?.grayIsPicture

/** Fields that only make sense for measured values. */
export const needsValues = (recipe: ConvertRecipe) =>
  recipe.page !== undefined ||
  recipe.range !== undefined ||
  recipe.palette !== undefined ||
  recipe.component !== undefined ||
  (recipe.format !== undefined && !isPictureFormat(recipe.format))

export const openFields = [
  'page',
  'dataset',
  'axes',
  'at',
  'kind',
  'stored',
  'channel',
  'frame',
  'tolerantDecoding',
  'region',
] as const
const outputFields = [
  'range',
  'palette',
  'background',
  'format',
  'accept',
  'quality',
  'lossless',
  'maxBytes',
  'maxBase64Bytes',
] as const

export function pick<T extends object, K extends keyof T>(
  value: T,
  keys: readonly K[],
): Partial<Pick<T, K>> {
  const result: Partial<Pick<T, K>> = {}
  for (const key of keys) if (value[key] !== undefined) result[key] = value[key]
  return result
}

export function targetSize({ width, height }: ConvertRecipe) {
  if (width) return height ? { width, height } : { width }
  if (height) return { height }
}

/** How a recipe shows and writes the picture. */
export function outputOf(recipe: ConvertRecipe): OutputOptions {
  return pick(
    recipe,
    recipe.background === 'transparent'
      ? outputFields.filter((key) => key !== 'background')
      : outputFields,
  )
}

/** The name of the output of a converted program. */
export const outputName = 'picture'

/**
 * The same work as a program: `open`, optional `component` and `resize` steps and one output. `maxPixels` depends
 * on the file, so a finished recipe has it replaced by a width and a height.
 */
export function toProgram(
  recipe: ConvertRecipe,
  { reader }: { readonly reader?: string } = {},
): Program {
  const open = { ...(reader ? { reader } : {}), ...pick(recipe, openFields) }
  const { component, fit } = recipe
  const target = targetSize(recipe)
  const size = fit === 'contain' ? pick(recipe, ['fit', 'background']) : pick(recipe, ['fit'])
  const output: Output = outputOf(recipe)
  return {
    version: 1,
    ...(Object.keys(open).length ? { open } : {}),
    steps: [
      ...(component === undefined ? [] : [{ component: { index: component } }]),
      ...(target ? [{ resize: { ...target, ...size } }] : []),
    ],
    outputs: { [outputName]: output },
  }
}

/** A picture is one file. */
export function fileSink(sink: ImageSink | EntrySink | undefined): ImageSink | undefined {
  if (sink && 'put' in sink)
    throw invalidInput('A folder takes "ome-zarr" only. A picture is one file, so use a file sink.')
  return sink
}
