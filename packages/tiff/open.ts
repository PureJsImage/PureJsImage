import { type ConvertRecipe, ImageError, openImage } from 'purejsimage'
import { openTiffDocument } from 'purejsimage/tiff'
import {
  checkFile,
  checkImage,
  type FileInput,
  inspectAll,
  lifetime,
  type OpenOptions,
  type OpenPath,
  type Picture,
  type PictureOptions,
  pictureOf,
  planesOf,
  problemOf,
  readerSource,
  refuseChoice,
  sourceOf,
  type Values,
} from '../shared/format-file.ts'

export type { FileInput, OpenOptions as TiffOptions, Picture, Values as TiffValues }

/** One picture: a page, an image of its own size, or one plane of a stack. */
export interface TiffImage {
  /** The number for `toImage` and `values`. Starts at 0. */
  readonly image: number
  readonly width: number
  readonly height: number
  /** How the file stores a value, such as `uint8`, `uint16`, `float32`, or `uint1` for black and white. */
  readonly type: string
  /** Values of each pixel, such as 3 for red, green and blue. */
  readonly channels: number
  /** The place in a stack, such as `{ z: 3, channel: 0 }`. */
  readonly at?: Readonly<Record<string, number>>
  readonly unit?: string
  /** What the picture is for, such as the label of a slide, when the file says so. */
  readonly role?: string
}

export interface TiffImageOptions
  extends PictureOptions,
    Pick<ConvertRecipe, 'range' | 'palette' | 'component' | 'kind' | 'stored'> {}

export interface TiffValueOptions {
  readonly region?: NonNullable<ConvertRecipe['region']>
  /** The numbers as the file stores them, before a scale and offset of the file. */
  readonly stored?: boolean
  readonly signal?: AbortSignal
}

export interface TiffImagesOptions extends OpenOptions, Omit<TiffImageOptions, 'signal'> {
  /** Numbers of images, from 0. Default all. */
  readonly images?: readonly number[]
}

type Document = Awaited<ReturnType<typeof openTiffDocument>>
type Address = Pick<ConvertRecipe, 'dataset' | 'frame'> & {
  readonly at?: Readonly<Record<string, number>>
}

/** Read all pages, including those beyond the list returned by inspection. */
async function pagesOf({ topLevelDirectories }: Document) {
  const pages: Omit<TiffImage, 'image'>[] = []
  for (const directory of topLevelDirectories) {
    const { width, height, samplesPerPixel, bitsPerSample, sampleFormats } = directory
    // Orientations 5 to 8 swap the sides. The library turns the picture upright.
    const turned = directory.getTagInfo?.(274) && (await directory.getTag(274, { maxBytes: 8 }))
    const swap = turned?.kind === 'numbers' && (turned.values[0] ?? 1) > 4
    const kind = { 2: 'int', 3: 'float' }[sampleFormats[0] ?? 1] ?? 'uint'
    pages.push({
      width: swap ? height : width,
      height: swap ? width : height,
      type: `${kind}${bitsPerSample[0] ?? 1}`,
      channels: samplesPerPixel,
    })
  }
  return pages
}

export type TiffFile = Awaited<ReturnType<typeof open>>

export async function open(input: FileInput, options: OpenOptions = {}, openPath?: OpenPath) {
  const life = lifetime('TIFF', options.signal)
  const file = await sourceOf(input, options)
  let found = await inspectAll(file, options)
  const document = await openTiffDocument(await readerSource(file, openPath), options).catch(
    () => undefined,
  )
  options.signal?.throwIfAborted()
  const shared = {
    ...(options.limits ? { limits: options.limits } : {}),
    ...(await photoReader()),
  }
  /** Core 0.30 needs the photo reader for scans with both color and black-and-white pages. */
  async function photoReader() {
    if (found.datasets.length || !document) return {}
    const reader = 'purejsimage/codecs/tiff'
    const photos = await inspectAll(file, { ...options, reader }).catch(() => undefined)
    options.signal?.throwIfAborted()
    if (photos?.status === 'limit-exceeded') found = photos
    if (!photos?.datasets.length) return {}
    found = photos
    return { reader }
  }
  const ours = document !== undefined || /TIFF/u.test(found.format ?? '')
  if (!ours || !found.datasets.length) throw problemOf(found, 'TIFF', ours)
  checkFile(found, options.limits)

  const images: TiffImage[] = []
  const addresses: Address[] = []
  const add = (address: Address, image: Omit<TiffImage, 'image'>) => {
    images.push({ image: images.length, ...image })
    addresses.push(address)
  }
  for (const dataset of found.datasets) {
    const { index, width = 0, height = 0, sampleType, components, role } = dataset
    if (!sampleType && document) {
      for (const [frame, page] of (await pagesOf(document)).entries()) add({ frame }, page)
      continue
    }
    const unit = components?.[0]?.unit
    for (const at of planesOf(dataset, 'TIFF'))
      add(
        { dataset: index, ...(Object.keys(at).length ? { at } : {}) },
        {
          width,
          height,
          type: sampleType ?? 'unknown',
          channels: components?.length ?? 1,
          ...(Object.keys(at).length ? { at } : {}),
          ...(unit ? { unit } : {}),
          ...(role ? { role } : {}),
        },
      )
  }

  function addressOf(image: number, options: object) {
    refuseChoice(options, 'image')
    const [address, picture] = [addresses[image], images[image]]
    if (address && picture) {
      checkImage(picture, shared.limits)
      return address
    }
    throw new ImageError(
      'INVALID_INPUT',
      `This TIFF has no image ${image}. Use a number from 0 to ${images.length - 1}.`,
    )
  }

  return {
    /** Every page, image and plane, in the order of the file. */
    images: images as readonly TiffImage[],

    async toImage(image: number, options: TiffImageOptions = {}): Promise<Picture> {
      const { signal: own, ...recipe } = options
      const address = addressOf(image, recipe)
      return pictureOf(file, { ...recipe, ...address }, { signal: life.during(own), ...shared })
    },

    /** The values as one typed array, row by row, with the channels of a pixel together. */
    async values(image: number, options: TiffValueOptions = {}): Promise<Values> {
      const { signal: own, ...choice } = options
      const address = addressOf(image, choice)
      const signal = life.during(own)
      return openImage(file, { ...choice, ...address, ...shared, signal }).pixels({ signal })
    },

    close: life.close,
  }
}

export async function* toImages(
  input: FileInput,
  options: TiffImagesOptions = {},
  openPath?: OpenPath,
) {
  const { images, signal, limits, ...recipe } = options
  const tiff = await open(
    input,
    { ...(signal ? { signal } : {}), ...(limits ? { limits } : {}) },
    openPath,
  )
  try {
    for (const image of images ?? tiff.images.map(({ image }) => image))
      yield { image, ...(await tiff.toImage(image, recipe)) }
  } finally {
    tiff.close()
  }
}
