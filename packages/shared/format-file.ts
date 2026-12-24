import {
  type ConvertInput,
  type ConvertOptions,
  type ConvertRecipe,
  convert,
  ImageError,
  type ImageInput,
  type Inspection,
  inspect,
} from 'purejsimage'
import { HttpRangeSource } from 'purejsimage/sources/http-range'

/** A path in Node.js, a File, a Blob, bytes, an ImageSource, or an HTTP address as a URL object. */
export type FileInput = ImageInput | URL

export type Limits = NonNullable<ConvertOptions['limits']>

export interface OpenOptions {
  /** Ends the opening and every later read of this file. */
  readonly signal?: AbortSignal
  readonly limits?: Limits
}

export interface Picture {
  readonly bytes: Uint8Array
  readonly width: number
  readonly height: number
  readonly mimeType: string
  /** What the picture does not show, or shows in another way than the file. Read them. */
  readonly notes: readonly string[]
}

/** The options of `convert` in purejsimage that do not choose another picture. */
export interface PictureOptions
  extends Pick<
    ConvertRecipe,
    | 'region'
    | 'width'
    | 'height'
    | 'maxPixels'
    | 'fit'
    | 'background'
    | 'quality'
    | 'lossless'
    | 'maxBytes'
    | 'maxBase64Bytes'
  > {
  /** Default `png`. */
  readonly format?: 'png' | 'jpeg' | 'webp' | 'avif'
  readonly signal?: AbortSignal
}

const openers: Readonly<Record<string, string>> = {
  PDF: 'openPdf from @purejsimage/pdf',
  TIFF: 'openTiff from @purejsimage/tiff',
  PSD: 'openPsd from @purejsimage/psd',
  PSB: 'openPsd from @purejsimage/psd',
  'DICOM Part 10 Image': 'openDicom from @purejsimage/dicom',
}

/** The error for a file that is not the wanted one, or that the library cannot read. */
export function problemOf(found: Inspection, wanted: string, ours: boolean) {
  const { format, message = '' } = found
  if (!ours)
    return new ImageError(
      'UNSUPPORTED_FORMAT',
      format
        ? `This file is ${format} and not ${wanted}. Use ${openers[format] ?? 'convert from purejsimage'}.`
        : `This file is not ${wanted}. ${message}`,
    )
  const code = found.code === 'TRUNCATED_INPUT' || found.code === 'LIMIT_EXCEEDED'
  return new ImageError(code ? found.code : 'INVALID_INPUT', message)
}

/** One source for all reads of a URL, so that parts of the file load once. */
export async function sourceOf(input: FileInput, { signal }: OpenOptions) {
  if (!(input instanceof URL)) return input
  try {
    return await HttpRangeSource.open(input, signal ? { signal } : {})
  } catch (error) {
    signal?.throwIfAborted()
    // This error says what to do. The one of the source is about its protocol.
    await inspect(input)
    throw error
  }
}

/** The signals of one open file. `close` ends reads that still run and refuses later ones. */
export function lifetime(name: string, opening?: AbortSignal) {
  const closing = new AbortController()
  return {
    during(call?: AbortSignal) {
      const signal = AbortSignal.any(
        [closing.signal, opening, call].filter((signal) => signal !== undefined),
      )
      signal.throwIfAborted()
      return signal
    },
    close() {
      closing.abort(
        new ImageError('INVALID_INPUT', `This ${name} is closed. Open it again to read from it.`),
      )
    },
  }
}

/** `convert` reports what it left out. The caller of these packages chose one picture of many. */
const chosen = new Set(['FRAMES_DROPPED', 'PLANES_DROPPED', 'DATASETS_DROPPED'])

export async function pictureOf(
  input: ConvertInput<ImageInput>,
  recipe: ConvertRecipe,
  options: ConvertOptions,
): Promise<Picture> {
  const result = await convert(input, { format: 'png', ...recipe }, options)
  const { bytes, width, height, mimeType, changes } = result
  const notes = changes.filter(({ code }) => !chosen.has(code)).map(({ message }) => message)
  return { bytes, width, height, mimeType, notes }
}
