import {
  BlobSource,
  type ConvertInput,
  type ConvertOptions,
  type ConvertRecipe,
  convert,
  ImageError,
  type ImageInput,
  type ImageSource,
  type Inspection,
  type InspectionOptions,
  inspect,
  MemorySource,
  type openImage,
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

/** What `openImage(...).pixels()` gives. The library has no public name for it. */
export type Values = Awaited<ReturnType<ReturnType<typeof openImage>['pixels']>>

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

/** Opens a path. Only the entry for Node.js can supply it. */
export type OpenPath = (path: string) => Promise<ImageSource>

/** Some readers of the library take a source and no other input. */
export async function readerSource(input: ImageInput, openPath?: OpenPath): Promise<ImageSource> {
  if (typeof input === 'string') {
    if (openPath) return openPath(input)
    throw new ImageError('INVALID_INPUT', 'A browser cannot open a path. Pass a File or Blob.')
  }
  if (input instanceof Blob) return new BlobSource(input)
  if (input instanceof ArrayBuffer) return new MemorySource(new Uint8Array(input))
  return input instanceof Uint8Array ? new MemorySource(input) : input
}

/** The inspection lists 40 pictures or layers at a time. */
export async function inspectAll(
  input: ImageInput,
  options: InspectionOptions,
): Promise<Inspection> {
  const first = await inspect(input, options)
  const datasets = [...first.datasets]
  for (let next = first.nextDataset; next !== undefined; ) {
    const more = await inspect(input, { ...options, dataset: next })
    datasets.push(...more.datasets)
    next = more.nextDataset
  }
  return { ...first, datasets }
}

const mostPlanes = 100_000

/** Every plane of a stack, as the index on each axis. The first axis changes fastest. */
export function planesOf({ axes, plane }: Inspection['datasets'][number], name: string) {
  const steps = axes.filter(({ id, length }) => !plane?.includes(id) && length > 1)
  const count = steps.reduce((all, { length }) => all * length, 1)
  if (count > mostPlanes)
    throw new ImageError(
      'LIMIT_EXCEEDED',
      `This ${name} has ${count} planes. Read one with openImage(file, { at }) from purejsimage.`,
    )
  return Array.from({ length: count }, (_, index) => {
    let rest = index
    const at: Record<string, number> = {}
    for (const { id, length } of steps) {
      at[id] = rest % length
      rest = Math.floor(rest / length)
    }
    return at
  })
}

/** What chooses one picture of a file. The first argument of a call does that here. */
const choosing = ['dataset', 'frame', 'at', 'page', 'axes', 'version']

export function refuseChoice(options: object, name: string) {
  const other = choosing.find((key) => key in options)
  if (other)
    throw new ImageError(
      'INVALID_INPUT',
      `Remove "${other}". The first argument chooses the ${name}.`,
    )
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
