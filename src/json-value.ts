import { invalidInput } from './errors.ts'

export type OperationJsonPrimitive = null | boolean | number | string
export type OperationJsonValue =
  | OperationJsonPrimitive
  | readonly OperationJsonValue[]
  | OperationJsonObject
export interface OperationJsonObject {
  readonly [key: string]: OperationJsonValue
}

export interface OperationValidationIssue {
  readonly code:
    | 'duplicate'
    | 'invalid-default'
    | 'invalid-id'
    | 'invalid-type'
    | 'invalid-value'
    | 'limit-exceeded'
    | 'missing-required'
    | 'non-finite'
    | 'out-of-range'
    | 'unknown-field'
  readonly path: string
  readonly message: string
}

export interface OperationValidationResult<Value> {
  readonly valid: boolean
  readonly issues: readonly OperationValidationIssue[]
  readonly value?: Value
}

export interface OperationValidationLimits {
  readonly maxDepth?: number
  readonly maxObjectKeys?: number
  readonly maxArrayLength?: number
  readonly maxInspectedValues?: number
  readonly maxIssues?: number
}

export interface ResolvedOperationValidationLimits {
  readonly maxDepth: number
  readonly maxObjectKeys: number
  readonly maxArrayLength: number
  readonly maxInspectedValues: number
  readonly maxIssues: number
}

export const defaultOperationValidationLimits: ResolvedOperationValidationLimits = Object.freeze({
  maxDepth: 32,
  maxObjectKeys: 1_024,
  maxArrayLength: 16_384,
  maxInspectedValues: 100_000,
  maxIssues: 256,
})

const positiveLimit = (value: number | undefined, fallback: number, name: string): number => {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${name} must be a positive safe integer`)
  }
  return value
}

export const resolveOperationValidationLimits = (
  limits: Readonly<OperationValidationLimits> = {},
): ResolvedOperationValidationLimits =>
  Object.freeze({
    maxDepth: positiveLimit(limits.maxDepth, defaultOperationValidationLimits.maxDepth, 'maxDepth'),
    maxObjectKeys: positiveLimit(
      limits.maxObjectKeys,
      defaultOperationValidationLimits.maxObjectKeys,
      'maxObjectKeys',
    ),
    maxArrayLength: positiveLimit(
      limits.maxArrayLength,
      defaultOperationValidationLimits.maxArrayLength,
      'maxArrayLength',
    ),
    maxInspectedValues: positiveLimit(
      limits.maxInspectedValues,
      defaultOperationValidationLimits.maxInspectedValues,
      'maxInspectedValues',
    ),
    maxIssues: positiveLimit(
      limits.maxIssues,
      defaultOperationValidationLimits.maxIssues,
      'maxIssues',
    ),
  })

export type UnknownRecord = { readonly [key: string]: unknown }

export const isRecord = (value: unknown): value is UnknownRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export const pointer = (path: string, key: string | number): string => {
  const encoded = String(key).replaceAll('~', '~0').replaceAll('/', '~1')
  return `${path}/${encoded}`
}

export class ValidationContext {
  readonly limits: ResolvedOperationValidationLimits
  readonly issues: OperationValidationIssue[] = []
  inspected = 0
  limitReported = false

  constructor(limits: Readonly<OperationValidationLimits>) {
    this.limits = resolveOperationValidationLimits(limits)
  }

  inspect(path: string): boolean {
    this.inspected += 1
    if (this.inspected <= this.limits.maxInspectedValues) return true
    if (!this.limitReported) {
      this.limitReported = true
      this.issue('limit-exceeded', path, 'Validation inspected too many values')
    }
    return false
  }

  issue(code: OperationValidationIssue['code'], path: string, message: string): void {
    if (this.issues.length >= this.limits.maxIssues) return
    this.issues.push(Object.freeze({ code, path, message }))
  }
}

export const plainRecord = (
  value: unknown,
  path: string,
  context: ValidationContext,
): UnknownRecord | undefined => {
  if (!isRecord(value)) {
    context.issue('invalid-type', path, 'Expected an object')
    return undefined
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    context.issue('invalid-type', path, 'Expected a plain object')
    return undefined
  }
  if (Object.getOwnPropertySymbols(value).length !== 0) {
    context.issue('invalid-value', path, 'Symbol keys are not JSON-safe')
  }
  const keys = Object.keys(value)
  if (keys.length > context.limits.maxObjectKeys) {
    context.issue('limit-exceeded', path, 'Object contains too many keys')
    return undefined
  }
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key)
    if (property === undefined || !('value' in property)) {
      context.issue('invalid-type', pointer(path, key), 'Expected a JSON data property')
      return undefined
    }
  }
  return value
}

export const cloneJson = (
  value: unknown,
  path: string,
  context: ValidationContext,
  depth: number,
): OperationJsonValue | undefined => {
  if (!context.inspect(path)) return undefined
  if (depth > context.limits.maxDepth) {
    context.issue('limit-exceeded', path, 'JSON value exceeds the nesting limit')
    return undefined
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      context.issue('non-finite', path, 'JSON numbers must be finite')
      return undefined
    }
    return value
  }
  if (Array.isArray(value)) {
    if (value.length > context.limits.maxArrayLength) {
      context.issue('limit-exceeded', path, 'Array exceeds the validation length limit')
      return undefined
    }
    const output: OperationJsonValue[] = []
    for (let index = 0; index < value.length; index += 1) {
      if (!(index in value)) {
        context.issue('invalid-value', pointer(path, index), 'JSON arrays must not contain holes')
        continue
      }
      const entry = cloneJson(value[index], pointer(path, index), context, depth + 1)
      if (entry !== undefined) output.push(entry)
    }
    return Object.freeze(output)
  }
  const record = plainRecord(value, path, context)
  if (record === undefined) {
    if (
      typeof value === 'undefined' ||
      typeof value === 'function' ||
      typeof value === 'symbol' ||
      typeof value === 'bigint'
    ) {
      context.issue('invalid-type', path, 'Value is not JSON-safe')
    }
    return undefined
  }
  const output: { [key: string]: OperationJsonValue } = {}
  for (const key of Object.keys(record)) {
    const entry = cloneJson(record[key], pointer(path, key), context, depth + 1)
    if (entry !== undefined) output[key] = entry
  }
  return Object.freeze(output)
}

export const optionalJsonObject = (
  value: unknown,
  path: string,
  context: ValidationContext,
): OperationJsonObject | undefined => {
  if (value === undefined) return undefined
  const cloned = cloneJson(value, path, context, 0)
  return isRecord(cloned) ? cloned : undefined
}

export const finish = <Value>(
  context: ValidationContext,
  value: Value | undefined,
): OperationValidationResult<Value> => {
  const issues = Object.freeze([...context.issues])
  return Object.freeze({
    valid: issues.length === 0 && value !== undefined,
    issues,
    ...(issues.length === 0 && value !== undefined ? { value } : {}),
  })
}

export const validateOperationJsonObject = (
  input: unknown,
  limits: Readonly<OperationValidationLimits> = {},
): OperationValidationResult<OperationJsonObject> => {
  const context = new ValidationContext(limits)
  const value = optionalJsonObject(input, '', context)
  return finish(context, value)
}

export const validateOperationJsonValue = (
  input: unknown,
  limits: Readonly<OperationValidationLimits> = {},
): OperationValidationResult<OperationJsonValue> => {
  const context = new ValidationContext(limits)
  const value = cloneJson(input, '', context, 0)
  return finish(context, value)
}

export const normalizeOperationJsonValue = (
  input: unknown,
  limits: Readonly<OperationValidationLimits> = {},
): OperationJsonValue => {
  const result = validateOperationJsonValue(input, limits)
  if (result.value !== undefined) return result.value
  throw invalidInput(result.issues[0]?.message ?? 'Invalid JSON value')
}

export const normalizeOperationJsonObject = (
  input: unknown,
  limits: Readonly<OperationValidationLimits> = {},
): OperationJsonObject => {
  const result = validateOperationJsonObject(input, limits)
  if (result.value !== undefined) return result.value
  throw invalidInput(result.issues[0]?.message ?? 'Invalid JSON object')
}
