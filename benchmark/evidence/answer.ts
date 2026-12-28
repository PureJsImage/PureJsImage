import type { Box, Reason } from './truth.ts'
import { reasons } from './truth.ts'

export interface GivenValue {
  readonly item: string
  readonly name: string
  readonly value?: number | string | undefined
  readonly unit?: string | undefined
  readonly file: string
  readonly page?: number | undefined
  readonly box?: Box | undefined
  readonly at?: readonly [number, number] | undefined
  readonly region?: readonly [number, number, number, number] | undefined
  readonly frame?: number | undefined
  readonly picture?: string | undefined
  readonly table?: string | undefined
}
export interface Answer {
  readonly answer: readonly string[]
  readonly values: readonly GivenValue[]
  readonly gaps: readonly {
    readonly item: string
    readonly name: string
    readonly reason: Reason
  }[]
}
/** The answer is not in the form that the task prints. */
export class Unreadable extends Error {}

type Fields = Readonly<Record<string, unknown>>
function fields(value: unknown, where: string, known: readonly string[]): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Unreadable(`${where} must be an object`)
  const extra = Object.keys(value).find((key) => !known.includes(key))
  if (extra !== undefined) throw new Unreadable(`${where} has the unknown field ${extra}`)
  return value as Fields
}
function list(value: unknown, where: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Unreadable(`${where} must be a list`)
  if (value.length > 1000) throw new Unreadable(`${where} has more than 1000 entries`)
  return value
}
function text(value: unknown, where: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 300)
    throw new Unreadable(`${where} must be a short text`)
  return value.trim()
}
function optionalText(value: unknown, where: string) {
  return value === undefined || value === null ? undefined : text(value, where)
}
function finite(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Unreadable(`${where} must be a number`)
  return value
}
function whole(value: unknown, where: string) {
  if (value === undefined || value === null) return undefined
  const number = finite(value, where)
  if (!Number.isInteger(number) || number < 0)
    throw new Unreadable(`${where} must be a whole number`)
  return number
}
function numbers(value: unknown, count: number, where: string) {
  if (value === undefined || value === null) return undefined
  const all = list(value, where)
  if (all.length !== count) throw new Unreadable(`${where} needs ${count} numbers`)
  return all.map((entry) => finite(entry, where))
}

/** Turns the text of answer.json into a checked answer, or says what is wrong with it. */
export function parseAnswer(json: string): Answer {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new Unreadable('answer.json is not JSON')
  }
  const top = fields(raw, 'answer.json', ['answer', 'values', 'gaps'])
  return {
    answer: list(top.answer, 'answer').map((entry) => text(entry, 'answer')),
    values: list(top.values, 'values').map((entry, index) => {
      const where = `values[${index}]`
      const one = fields(entry, where, [
        ...['item', 'name', 'value', 'unit', 'file', 'page', 'box'],
        ...['at', 'region', 'frame', 'picture', 'table'],
      ])
      const box = numbers(one.box, 4, `${where}.box`)
      const at = numbers(one.at, 2, `${where}.at`)
      const region = numbers(one.region, 4, `${where}.region`)
      const value =
        one.value === undefined || one.value === null
          ? undefined
          : typeof one.value === 'string'
            ? text(one.value, `${where}.value`)
            : finite(one.value, `${where}.value`)
      return {
        item: text(one.item, `${where}.item`),
        name: text(one.name, `${where}.name`),
        value,
        unit: optionalText(one.unit, `${where}.unit`),
        file: text(one.file, `${where}.file`).replace(/^\.\//, ''),
        page: whole(one.page, `${where}.page`),
        box: box && [box[0] ?? 0, box[1] ?? 0, box[2] ?? 0, box[3] ?? 0],
        at: at && [at[0] ?? 0, at[1] ?? 0],
        region: region && [region[0] ?? 0, region[1] ?? 0, region[2] ?? 0, region[3] ?? 0],
        frame: whole(one.frame, `${where}.frame`),
        picture: optionalText(one.picture, `${where}.picture`),
        table: optionalText(one.table, `${where}.table`),
      }
    }),
    gaps: list(top.gaps, 'gaps').map((entry, index) => {
      const where = `gaps[${index}]`
      const one = fields(entry, where, ['item', 'name', 'reason'])
      const reason = reasons.find((known) => known === one.reason)
      if (!reason) throw new Unreadable(`${where}.reason must be one of ${reasons.join(', ')}`)
      return {
        item: text(one.item, `${where}.item`),
        name: text(one.name, `${where}.name`),
        reason,
      }
    }),
  }
}
