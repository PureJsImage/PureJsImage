import type { Area } from './look-words.ts'

export type { Area }

/** What the model asks for. The hosts pass the arguments of a tool call as they came. */
export interface LookRequest {
  readonly path: string
  readonly page?: number
  readonly find?: string
  readonly dataset?: number
  /** Positions by the name of the axis, such as `{ z: '3' }`. */
  readonly plane: Readonly<Record<string, string>>
  readonly zoom?: Area
  readonly range?: readonly [number, number]
}

/** The part of the tool that every host shows to its model. Each word here is paid for in every request. */
export const lookTool = {
  name: 'purejsimage_look',
  description:
    'Show one picture from an image file or PDF: photos, TIFF, PSD, DICOM, GeoTIFF, FITS, microscopy stacks, PDF pages and figures. ' +
    'The answer says what the file holds, what is too small to see, and which pixel of the file a place in the picture is. ' +
    'Use zoom for small details. Use find to locate words or numbers in a PDF.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'The file' },
      page: {
        type: 'integer',
        description: 'PDF page, from 1. With find, the first page to search',
      },
      find: { type: 'string', description: 'Words or a number to find in the text of a PDF' },
      dataset: {
        type: 'integer',
        description: 'One image of several in the file, from 0, such as a PDF figure or PSD layer',
      },
      plane: {
        type: 'string',
        description: 'Position in a stack, such as "z=3,channel=0". The answer lists the choices',
      },
      zoom: {
        type: 'array',
        items: { type: 'number' },
        minItems: 4,
        maxItems: 4,
        description: 'Part to show larger: [x, y, width, height] in pixels of the file',
      },
      range: {
        type: 'array',
        items: { type: 'number' },
        minItems: 2,
        maxItems: 2,
        description: 'Values to draw as black and white, such as [0, 4095]',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
} as const

/** An answer in place of a picture. The message tells the agent what to do next. */
export class LookProblem extends Error {
  override name = 'LookProblem'
}

const fields: readonly string[] = Object.keys(lookTool.parameters.properties)

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null

/** Models send numbers as text, and null or an empty text for a field that they leave out. */
const given = (value: unknown) => (value === null || value === '' ? undefined : value)
const numeric = (value: unknown) =>
  typeof value === 'string' && value.trim() ? Number(value) : value

function whole(value: unknown, name: string, first: number) {
  if (given(value) === undefined) return
  const number = numeric(value)
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < first)
    throw new LookProblem(`Set "${name}" to a whole number from ${first}.`)
  return number
}

function text(value: unknown, name: string, most: number) {
  if (given(value) === undefined) return
  if (typeof value !== 'string' || value.length > most)
    throw new LookProblem(`Set "${name}" to a text of up to ${most} characters.`)
  return value
}

/** A list of numbers. Some models send it as a text, such as `"[0, 4095]"`. */
function numbers(value: unknown, count: number) {
  const items =
    typeof value === 'string' ? value.replace(/^\s*\[|\]\s*$/gu, '').split(/[\s,]+/u) : value
  const list = Array.isArray(items) ? items.map(numeric) : []
  return list.length === count && list.every((item) => Number.isFinite(item))
    ? list.map(Number)
    : undefined
}

/** Some models fill every field that they do not use with zeros. */
const isZero = (list?: readonly number[]) => !!list?.every((item) => item === 0)

function areaOf(value: unknown): Area | undefined {
  if (given(value) === undefined) return
  const list =
    isObject(value) && !Array.isArray(value) ? [value.x, value.y, value.width, value.height] : value
  const area = numbers(list, 4)
  if (isZero(area)) return
  const [x = 0, y = 0, width = 0, height = 0] = area ?? []
  if (width <= 0 || height <= 0)
    throw new LookProblem(
      'Set "zoom" to [x, y, width, height] in pixels of the file, such as [2100, 900, 800, 600].',
    )
  return { x, y, width, height }
}

function rangeOf(value: unknown): readonly [number, number] | undefined {
  if (given(value) === undefined) return
  const range = numbers(value, 2)
  if (isZero(range)) return
  const [low, high] = range ?? []
  if (low === undefined || high === undefined || low === high)
    throw new LookProblem('Set "range" to two different numbers, such as [0, 4095].')
  return [low, high]
}

/** `z=3,channel=0`. A colon, spaces and an object work too. */
function planeOf(value: unknown) {
  const plane: Record<string, string> = {}
  if (given(value) === undefined) return plane
  const parts = isObject(value)
    ? Object.entries(value).map(([key, index]) => `${key}=${String(index)}`)
    : String(value)
        .replace(/[{}"'\s]+/gu, ' ')
        .split(/[,;]| (?=[\w-]+ ?[=:])/u)
  for (const part of parts) {
    const [, key, index] = /^\s*([\w-]{1,64})\s*[=:]\s*([\w.:/-]{1,64})\s*$/u.exec(part) ?? []
    if (!key || !index)
      throw new LookProblem('Set "plane" to positions by name, such as "z=3" or "z=3,channel=0".')
    plane[key] = index
  }
  return plane
}

export function requestOf(input: unknown): LookRequest {
  if (!isObject(input)) throw new LookProblem('Pass an object with a "path".')
  const unknown = Object.keys(input).find((key) => !fields.includes(key))
  if (unknown !== undefined)
    throw new LookProblem(`This tool takes ${fields.join(', ')}. Leave out "${unknown}".`)
  const path = text(input.path, 'path', 4096)
  if (!path) throw new LookProblem('Set "path" to the file to look at.')
  const page = numeric(input.page) === 0 ? undefined : whole(input.page, 'page', 1)
  const find = text(
    typeof input.find === 'number' ? String(input.find || '') : input.find,
    'find',
    200,
  )?.trim()
  const zoom = areaOf(input.zoom)
  const range = rangeOf(input.range)
  const number = whole(input.dataset, 'dataset', 0)
  // 0 is an image too. Next to a field that can only be a filled one, it is not meant.
  const filled =
    numeric(input.page) === 0 || (!zoom && given(input.zoom)) || (!range && given(input.range))
  const dataset = number === 0 && filled ? undefined : number
  if (page !== undefined && dataset !== undefined)
    throw new LookProblem('Set "page" for a page of a PDF or "dataset" for one image, not both.')
  if (find && (zoom || dataset !== undefined))
    throw new LookProblem('Use "find" with "path" and "page" only. The answer has the zoom.')
  return {
    path,
    ...(page === undefined ? {} : { page }),
    ...(find ? { find } : {}),
    ...(dataset === undefined ? {} : { dataset }),
    plane: planeOf(input.plane),
    ...(zoom ? { zoom } : {}),
    ...(range ? { range } : {}),
  }
}
