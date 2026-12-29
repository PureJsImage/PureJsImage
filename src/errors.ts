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
  | 'VERIFICATION_FAILED'
  /** The function that was passed as `words` failed, or returned something that cannot be used. */
  | 'WORDS_FAILED'

export interface ImageErrorDetails {
  /** What the header of a rejected input identifies. A container does not identify its contents. */
  readonly input?:
    | 'empty'
    | 'text'
    | 'html'
    | 'svg'
    | 'archive'
    | 'compound'
    | 'audio'
    | 'video'
    | 'media'
    | 'unknown'
  /** A recipe change that lets the reader show a damaged picture. */
  readonly suggested?: { readonly tolerantDecoding: 'partial' }
  /** Readable rows and total height of a damaged picture. */
  readonly rows?: number
  readonly height?: number
  readonly check?: import('./convert/types.ts').ConversionCheck['name']
  readonly expected?: unknown
  readonly actual?: unknown
  readonly stage?: 'open' | 'plan' | 'decode' | 'transform' | 'encode' | 'write'
  /** The name of the option that set the limit, such as `maxManagedBytes`. */
  readonly limit?: string
  readonly unit?: 'bytes' | 'pixels' | 'frames' | 'steps'
  readonly allowed?: number
  /** Missing when it is not known. */
  readonly required?: number
  /** Smallest trial in `allowed` units, since a smaller picture or lower quality may fit. */
  readonly smallest?: number
  /** A global that this host lacks, such as `TextDecoder`. */
  readonly missing?: string
  /** Bytes that were already given to the sink of the caller. 0 for a refusal. */
  readonly bytesWritten?: number
  /** What the caller can do. `sameOutput` tells if the result would be identical. */
  readonly alternatives?: readonly {
    readonly change: string
    readonly sameOutput: boolean
    readonly requiredBytes?: number
  }[]
}

export class ImageError extends Error {
  readonly code: ImageErrorCode

  declare readonly details?: ImageErrorDetails

  constructor(
    code: ImageErrorCode,
    message: string,
    options?: ErrorOptions & { details?: ImageErrorDetails },
  ) {
    super(message, options)
    this.name = 'ImageError'
    this.code = code
    if (options?.details) this.details = options.details
  }
}

export const invalidInput = (message: string): ImageError =>
  new ImageError('INVALID_INPUT', message)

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

export const missingEncoder = (format: string, registered: object | undefined): ImageError =>
  unsupportedOperation(
    registered
      ? `The ${format} codec has no encoder.`
      : `Register ${format}Codec from purejsimage/codecs/${format}.`,
  )

/** The code of an error for a log, without its message. */
export const failureCode = (error: unknown): string =>
  error instanceof ImageError ? error.code : 'UNKNOWN'

/** Name a class that the host lacks. */
export function missingGlobal(missing: string, cause?: ReferenceError): never {
  throw new ImageError('UNSUPPORTED_OPERATION', `Provide ${missing}.`, {
    cause,
    details: { missing },
  })
}

export function rejectInput(message: string): never {
  throw invalidInput(message)
}

export function rejectOperation(message: string): never {
  throw unsupportedOperation(message)
}
