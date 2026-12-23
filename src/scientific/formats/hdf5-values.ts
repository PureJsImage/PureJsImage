import { invalidInput, limitExceeded } from '../../errors.ts'

export const positiveSafeInteger = (label: string, value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${label} must be a positive safe integer`)
  }
  return value
}

export const requireBytes = (
  bytes: Uint8Array,
  offset: number,
  length: number,
  label: string,
): void => {
  if (offset < 0 || length < 0 || offset + length > bytes.byteLength) {
    throw invalidInput(`${label} is truncated`)
  }
}

export const littleEndianUint16 = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)

export const littleEndianUint32 = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24)) >>>
  0

export const littleEndianUnsigned = (bytes: Uint8Array, offset: number, width: number): bigint => {
  let value = 0n
  for (let index = width - 1; index >= 0; index -= 1) {
    value = (value << 8n) | BigInt(bytes[offset + index] ?? 0)
  }
  return value
}

export const paddedToEight = (value: number): number => (value + 7) & ~7

export const hasSignature = (bytes: Uint8Array, signature: string): boolean => {
  if (bytes.byteLength < signature.length) return false
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature.charCodeAt(index)) return false
  }
  return true
}

export const encodedWidthForMaximum = (value: bigint): number => {
  let width = 1
  let maximum = 0xffn
  while (value > maximum) {
    width += 1
    maximum = (maximum << 8n) | 0xffn
  }
  return width
}

export const boundedNumber = (value: bigint, maximum: number, label: string): number => {
  if (value > BigInt(maximum)) throw limitExceeded(`${label} ${value} exceeds limit ${maximum}`)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw invalidInput(`${label} ${value} exceeds the safe integer range`)
  }
  return Number(value)
}

export const allZero = (bytes: Uint8Array, start: number, end = bytes.byteLength): boolean => {
  for (let index = start; index < end; index += 1) {
    if (bytes[index] !== 0) return false
  }
  return true
}

/** Check just the limits declared by this part of the reader, in declaration order. */
export function numericLimits<Key extends string>(
  label: string,
  defaults: Readonly<Record<Key, number>>,
  options: Readonly<Partial<Record<NoInfer<Key>, number>>>,
): Readonly<Record<Key, number>> {
  const result: Record<Key, number> = { ...defaults }
  for (const key in result) {
    if (!Object.hasOwn(result, key)) continue
    const value = options[key] ?? defaults[key]
    if (!Number.isSafeInteger(value) || value < 1)
      throw invalidInput(`${label} ${key} must be a positive safe integer`)
    result[key] = value
  }
  return Object.freeze(result)
}
