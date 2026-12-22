export type ImageErrorCode =
  | 'INVALID_INPUT'
  | 'LIMIT_EXCEEDED'
  | 'TRUNCATED_INPUT'
  | 'UNSUPPORTED_FORMAT'
  | 'UNSUPPORTED_OPERATION'
  /** The file holds several images. `convert` lists them and suggests a recipe. */
  | 'CHOOSE_DATASET'
  | 'CHOOSE_PLANE'
  | 'CHOOSE_COMPONENT'
  | 'CHOOSE_READER'
  /** The file opens, but it holds no image, such as a single spectrum. */
  | 'NOT_AN_IMAGE'
  /** A result is not as an `expect` step of the program says. */
  | 'EXPECT_FAILED'

export class ImageError extends Error {
  readonly code: ImageErrorCode

  constructor(code: ImageErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ImageError'
    this.code = code
  }
}

export const invalidInput = (message: string): ImageError =>
  new ImageError('INVALID_INPUT', message)

// Matching pairs of letters also find short names like "axes" in "displayAxes".
export function validNames(key: string, allowed: readonly string[]): string {
  const typed = key.slice(0, 64).toLowerCase()
  const names = [...allowed]
  let best = 0
  let first = 0
  for (const [index, name] of names.entries()) {
    const lower = name.toLowerCase()
    let score = 0
    for (let i = 1; i < typed.length; i++) {
      if (lower.includes(typed.slice(i - 1, i + 1))) score++
    }
    if (score > best) {
      best = score
      first = index
    }
  }
  names.unshift(...names.splice(first, 1))
  return names.join(', ') || 'none'
}

export function checkKeys(value: object, allowed: readonly string[], what = 'field') {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw invalidInput(
        `Unknown ${what} "${key.slice(0, 64)}". Valid ${what}s: ${validNames(key, allowed)}.`,
      )
}

export const limitExceeded = (message: string): ImageError =>
  new ImageError('LIMIT_EXCEEDED', message)

export const truncatedInput = (message: string): ImageError =>
  new ImageError('TRUNCATED_INPUT', message)

/** Data that goes on after the end of the file means that the file was cut off. */
export const checkFileEnd = (end: number, fileSize: number): void => {
  if (end > fileSize)
    throw truncatedInput(
      `The file is cut off. Its data goes on to byte ${end}, and the file has ${fileSize} bytes`,
    )
}

export const unsupportedFormat = (message: string): ImageError =>
  new ImageError('UNSUPPORTED_FORMAT', message)

export const unsupportedOperation = (message: string): ImageError =>
  new ImageError('UNSUPPORTED_OPERATION', message)

export const missingEncoder = (format: string, registered: boolean): ImageError =>
  unsupportedOperation(
    registered
      ? `The registered ${format} codec has no encoder.`
      : `Add ${format}Codec from purejsimage/codecs/${format} to createImageLibrary() to encode ${format}.`,
  )

/** The code of an error for a log, without its message. */
export const failureCode = (error: unknown): string =>
  error instanceof ImageError ? error.code : 'UNKNOWN'
