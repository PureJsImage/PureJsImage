import { invalidInput } from '../errors.ts'
import { validNames } from '../input-keys.ts'

// Small checks for values that come from outside. They have a file of their own, so that a photo
// does not load the scientific readers to check an option.

export type UnknownRecord = { readonly [key: string]: unknown }

export const isUnknownArray = (value: unknown): value is readonly unknown[] => Array.isArray(value)

const isUnknownRecord = (value: unknown): value is UnknownRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export const recordValue = (value: unknown, label: string): UnknownRecord => {
  if (!isUnknownRecord(value)) throw invalidInput(`${label} must be an object`)
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw invalidInput(`${label} must be a plain object`)
  }
  if (Object.getOwnPropertySymbols(value).length !== 0) {
    throw invalidInput(`${label} must not contain symbol keys`)
  }
  return value
}

export const arrayValue = (value: unknown, label: string): readonly unknown[] => {
  if (!isUnknownArray(value)) throw invalidInput(`${label} must be an array`)
  return value
}

export const onlyKeys = (value: UnknownRecord, allowed: readonly string[], label: string): void => {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key))
      throw invalidInput(
        `${label} contains unknown property ${key.slice(0, 64)}. Use ${validNames(key, allowed)}.`,
      )
  }
}

export const requiredString = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalidInput(`${label} must be a non-empty string`)
  }
  return value
}

export const positiveInteger = (value: unknown, label: string): number => {
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < 1) {
    throw invalidInput(`${label} must be a positive safe integer`)
  }
  return value
}

export const finiteNumber = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidInput(`${label} must be finite`)
  }
  return value
}

/** Reject absolute, backslash, empty-segment, and traversal-like companion names. */
export const normalizeScientificRelativeName = (value: unknown): string => {
  const name = requiredString(value, 'Scientific companion relative name').normalize('NFC')
  if (
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.includes('\\') ||
    name.includes('\0') ||
    /^[a-z][a-z0-9+.-]*:/i.test(name)
  ) {
    throw invalidInput('Scientific companion name must be a normalized relative name')
  }
  const segments = name.split('/')
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    throw invalidInput('Scientific companion name must not contain empty or traversal segments')
  }
  return name
}
