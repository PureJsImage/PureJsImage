import { asksPlaces, type Question, questionOf } from '../cite/cite.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { isRecord } from '../json-value.ts'
import { choices } from '../picture.ts'
import type { Ask, Job, LimitInRow } from './types.ts'
import { compareNumbers, stepsBetween } from './units.ts'

const questionFields = [
  'row',
  'heading',
  'find',
  'near',
  'region',
  'point',
  'measure',
  'object',
  'column',
  ...choices,
] as const
const valueFields = ['ask', 'each', 'unit', 'min', 'max'] as const
const mostValues = 100
const mostAsks = 20
/** These are also names of files. */
const nameRule = /^[\p{L}\p{N}](?:[\p{L}\p{N} _-]{0,58}[\p{L}\p{N}_-])?$/u

/** Names of the heading over the limit, from the wide one down. */
export interface Beside {
  readonly heading: readonly string[]
}
/** A whole number that a number in JSON would round. */
export interface Exact {
  readonly exact: string
}
export type Bound = number | string | Beside | Exact
export const isInRow = (bound: Bound | undefined): bound is Beside =>
  typeof bound === 'object' && 'heading' in bound

export interface CheckedAsk {
  readonly options: Omit<Ask, 'each'>
  readonly each: string | undefined
  readonly question: Question
}
export interface CheckedValue {
  readonly name: string
  readonly asks: readonly CheckedAsk[]
  readonly unit: string | undefined
  readonly min: Bound | undefined
  readonly max: Bound | undefined
}
export interface CheckedJob {
  /** The job as plain JSON, as it was given. */
  readonly job: { readonly values: Readonly<Record<string, unknown>> }
  readonly values: readonly CheckedValue[]
}

/** Say in which value a mistake is. */
async function named<T>(place: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (!(error instanceof ImageError)) throw error
    throw invalidInput(`${place}: ${error.message}`)
  }
}

function text(value: unknown, field: string, example: string) {
  if (value === undefined) return
  if (typeof value !== 'string' || !value.trim() || value.length > 100)
    throw invalidInput(`Set "${field}" to a text, such as ${example}.`)
  return value.trim()
}

const isLimit = (value: unknown): value is LimitInRow =>
  isRecord(value) &&
  (typeof value.heading === 'string' ||
    (Array.isArray(value.heading) && value.heading.every((one) => typeof one === 'string')))

/** Whether JSON can round this whole number. */
const isLarge = (value: number) => Number.isInteger(value) && !Number.isSafeInteger(value)
const isNumber = /^[-+]?\d{1,40}(?:\.\d{1,10})?(?:e[-+]?\d{1,3})?$/iu

async function bound(
  value: unknown,
  field: 'min' | 'max',
  own: string,
  names: readonly string[],
): Promise<Bound | undefined> {
  if (value === undefined) return
  if (typeof value === 'number' && isLarge(value))
    throw invalidInput(
      `"${field}" is beyond ${Number.MAX_SAFE_INTEGER}, where JSON rounds whole numbers. Write it in quotes, such as "9007199254740993" or "1e20".`,
    )
  if (typeof value === 'string' && isNumber.test(value) && isLarge(Number(value)))
    return { exact: value }
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (isLimit(value)) {
    checkKeys(value, ['heading'], `field of "${field}"`)
    // The question checks these names as those of any other heading.
    return { heading: (await questionOf({ heading: value.heading })).named?.heading ?? [] }
  }
  if (typeof value !== 'string')
    throw invalidInput(
      `Set "${field}" to a number, to the name of another value, or to { "heading": "Limit" } for the limit in the same row.`,
    )
  const others = names.filter((name) => name !== own)
  if (!others.includes(value))
    throw invalidInput(
      `"${field}" is "${value.slice(0, 60)}", and no other value of the job has this name. ${others.length ? `The others are ${others.map((name) => `"${name}"`).join(', ')}.` : 'Add one, or write a number without quotes.'}`,
    )
  return value
}

const isAsk = (value: Readonly<Record<string, unknown>>): value is CheckedAsk['options'] =>
  Object.keys(value).every((key) => questionFields.some((field) => field === key))

const eachOf = (value: unknown) =>
  text(value, 'each', '"value", "row", or the heading over the names of the rows')

async function askOf(given: unknown, every: string | undefined): Promise<CheckedAsk> {
  if (!isRecord(given)) throw invalidInput('Write a question such as { "row": "Output power" }.')
  checkKeys(given, [...questionFields, 'each'])
  const { each: own, ...value } = given
  const each = eachOf(own) ?? every
  if (!isAsk(value) || !Object.keys(value).length)
    throw invalidInput(
      'It has no question. Set "row" and "heading", "find", "region", "point" or "measure".',
    )
  const { row, heading, measure } = value
  if (asksPlaces(measure) || (each === 'place' && heading === undefined)) {
    if (each !== 'place' || value.point !== undefined || row !== undefined || heading !== undefined)
      throw invalidInput(
        'Use "each": "place" with a peak ratio and leave out point, row and heading.',
      )
    const { placeQuestion } = await import('../analysis/measurements/places.ts')
    placeQuestion(measure)
  } else if (each === 'object') {
    if (!isRecord(measure) || !('steps' in measure) || value.column === undefined)
      throw invalidInput(
        '"each": "object" needs a program in "measure", and a "column" of its table.',
      )
    if (value.object !== undefined)
      throw invalidInput('"each": "object" takes every object. Leave out "object".')
  } else if (each === 'value') {
    if (row === undefined && heading === undefined)
      throw invalidInput('"each": "value" takes every value with these names. Set "row".')
    const wrong = questionFields.find(
      (key) => !['row', 'heading', 'page'].includes(key) && value[key] !== undefined,
    )
    if (wrong)
      throw invalidInput(`"each": "value" takes "row", "heading" and "page". Leave out "${wrong}".`)
  } else if (each !== undefined) {
    if (heading === undefined)
      throw invalidInput('"each" takes every row below a heading. Set "heading".')
    if (row !== undefined)
      throw invalidInput(
        '"each" takes every row. Leave out "row", and set "each" to the heading over the names of the rows. For every value of one row, set "each" to "value".',
      )
  }
  return { options: value, each, question: await questionOf(value) }
}

async function checkedValue(name: string, value: unknown, names: readonly string[]) {
  if (!isRecord(value)) throw invalidInput('Write a question such as { "row": "Output power" }.')
  checkKeys(value, [...questionFields, ...valueFields])
  const { ask, each: every, unit: unitOf, min: least, max: most, ...own } = value
  const each = eachOf(every)
  const unit = text(unitOf, 'unit', '"W"')
  const [min, max] = [await bound(least, 'min', name, names), await bound(most, 'max', name, names)]
  if ((min ?? max) !== undefined && unit === undefined)
    throw invalidInput('Set "unit" for a comparison, such as "W", or "1" for a plain number.')
  const [low, high] = [min, max].map((one) =>
    typeof one === 'object' && 'exact' in one ? one.exact : typeof one === 'number' ? one : '',
  )
  if (compareNumbers(low ?? '', high ?? '') === 1) throw invalidInput('"min" is larger than "max".')
  if (ask !== undefined && (!Array.isArray(ask) || !ask.length || ask.length > mostAsks))
    throw invalidInput(`Set "ask" to a list of 1 to ${mostAsks} questions.`)
  const [beside] = ask === undefined ? [] : Object.keys(own)
  if (beside)
    throw invalidInput(`"ask" has the questions. Put "${beside}" into each one that needs it.`)
  const list: readonly unknown[] = Array.isArray(ask) ? ask : [own]
  const asks: CheckedAsk[] = []
  for (const [i, one] of list.entries())
    asks.push(
      Array.isArray(ask)
        ? await named(`question ${i + 1}`, () => askOf(one, each))
        : await askOf(one, each),
    )
  if ([min, max].some(isInRow) && asks.some(({ each, question }) => !each || !question.named))
    throw invalidInput(
      'A limit such as { "heading": "Limit" } is in the row of each value. Set "each" to "value" or the heading over the row names.',
    )
  if (
    unit !== undefined &&
    unit !== '1' &&
    asks.some((a) => a.each === 'place' && a.question.recipe?.by === 'request')
  )
    throw invalidInput('Use unit "1" for peak ratios.')
  return { name, asks, unit, min, max }
}

/** Check a job. A wrong one fails here, before a file is read. */
export async function checkedJob(given: Job | unknown): Promise<CheckedJob> {
  // A program can be an object of the library that knows how to become JSON.
  const plain: unknown = JSON.parse(JSON.stringify(given) ?? 'null')
  if (!isRecord(plain) || !isRecord(plain.values))
    throw invalidInput(
      'A job is { "values": { "power": { "row": "Output power", "heading": "Measured" } } }.',
    )
  checkKeys(plain, ['values'], 'field of the job')
  const names = Object.keys(plain.values)
  if (!names.length || names.length > mostValues)
    throw invalidInput(`Give the job 1 to ${mostValues} values.`)
  const values: CheckedValue[] = []
  const known = new Set<string>()
  for (const [name, value] of Object.entries(plain.values)) {
    if (!nameRule.test(name))
      throw invalidInput(
        `"${name.slice(0, 60)}" is no name for a value. Use letters, digits, spaces, "-" and "_", at most 60.`,
      )
    if (known.has(name.toLowerCase()))
      throw invalidInput(`Two values have the name "${name}". Names must differ in more than case.`)
    known.add(name.toLowerCase())
    values.push(await named(`Value "${name}"`, () => checkedValue(name, value, names)))
  }
  for (const { name, unit = '', min, max } of values)
    for (const other of [min, max]) {
      const limit = values.find((one) => one.name === other)
      if (limit && (limit.unit === undefined || stepsBetween(limit.unit, unit) === undefined))
        throw invalidInput(
          `Value "${limit.name}": ${limit.unit === undefined ? 'Set "unit" here too' : `"${limit.unit}" cannot be converted to "${unit}"`}, because "${name}" is compared with it.`,
        )
    }
  return { job: { values: plain.values }, values }
}
