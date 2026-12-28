import { invalidInput } from '../errors.ts'
import { recordValue } from '../scientific/input-values.ts'

/** What a citation from outside has in place of a field. */
export const wrong = (what: string) =>
  invalidInput(`This citation is damaged: ${what}. Pass one of the "citations" that cite() gave.`)

export function record(value: unknown, name: string) {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw wrong(`"${name}" must be an object`)
  return recordValue(value, `"${name}"`)
}
export function text(value: unknown, name: string, most: number) {
  if (typeof value !== 'string' || value.length > most)
    throw wrong(`"${name}" must be a text of at most ${most} characters`)
  return value
}
export function whole(value: unknown, name: string, least: number, most: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < least || value > most)
    throw wrong(`"${name}" must be a whole number from ${least} to ${most}`)
  return value
}
export function hex(value: unknown, name: string, digits: number) {
  if (typeof value !== 'string' || value.length !== digits || !/^[\da-f]+$/u.test(value))
    throw wrong(`"${name}" must have ${digits} hexadecimal digits`)
  return value
}
export function list(value: unknown, name: string, most: number): readonly unknown[] {
  if (!Array.isArray(value) || value.length > most)
    throw wrong(`"${name}" must be a list of at most ${most} entries`)
  return value
}
export const optional = <T>(value: unknown, read: (value: unknown) => T) =>
  value === undefined || value === null ? undefined : read(value)
