import { type ConvertRecipe, ImageError, inspect, openImage } from 'purejsimage'
import { dicomReader } from 'purejsimage/scientific/readers/dicom'
import {
  checkFile,
  checkImage,
  type FileInput,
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
import { type DicomTags, type DicomWindow, tagsOf, windowsOf } from './tags.ts'
import { rangeOf } from './window.ts'

export type {
  DicomTags,
  DicomWindow,
  FileInput,
  OpenOptions as DicomOptions,
  Picture,
  Values as DicomValues,
}

export interface DicomFrame {
  /** The number for `toImage` and `values`. Starts at 0. */
  readonly frame: number
  readonly width: number
  readonly height: number
  /** The window that `toImage` uses when you set none. Without it, the range comes from the values. */
  readonly window?: DicomWindow
  /** The place in a slide with several focal planes or optical paths. */
  readonly at?: Readonly<Record<string, number>>
}

export interface DicomImageOptions
  extends PictureOptions,
    Pick<ConvertRecipe, 'range' | 'palette' | 'stored'> {
  /** Center and width of the values to show. Default the first window of the file. */
  readonly window?: DicomWindow
}

export interface DicomValueOptions {
  readonly region?: NonNullable<ConvertRecipe['region']>
  /** The numbers as the file stores them, before its slope and intercept. */
  readonly stored?: boolean
  readonly signal?: AbortSignal
}

export interface DicomImagesOptions extends OpenOptions, Omit<DicomImageOptions, 'signal'> {
  /** Numbers of frames, from 0. Default all. */
  readonly frames?: readonly number[]
}

export type DicomFile = Awaited<ReturnType<typeof open>>

export async function open(input: FileInput, options: OpenOptions = {}, openPath?: OpenPath) {
  const life = lifetime('DICOM', options.signal)
  const file = await sourceOf(input, options)
  const found = await inspect(file, options)
  const ours = found.format?.startsWith('DICOM') === true
  const [dataset] = found.datasets
  if (!ours || !dataset) throw problemOf(found, 'DICOM', ours)
  checkFile(found, options.limits)
  const { metadata } = await dicomReader.open({
    primary: { id: 'dicom', source: await readerSource(file, openPath) },
    ...(options.signal ? { signal: options.signal } : {}),
  })

  const { width = 0, height = 0, components = [], sampleType: type = 'uint8' } = dataset
  const [component] = components
  const tags = tagsOf(metadata)
  const { windows, firstOf } = windowsOf(metadata)
  // PureJsImage 0.30.0 has no such field, because it does not use windows. This package gives it the
  // range of one, except when the window counts in the values behind a table.
  const { shownWith } = metadata
  const table = component?.valueTable === 'not-applied'
  const usesWindow = shownWith === undefined ? !table : shownWith === 'window'
  const planes = planesOf(dataset, 'DICOM')
  const frames = planes.map(({ frame: own, ...at }, frame): DicomFrame => {
    const window = usesWindow ? firstOf(own ?? 0) : undefined
    return {
      frame,
      width,
      height,
      ...(window ? { window } : {}),
      ...(Object.keys(at).length ? { at } : {}),
    }
  })
  const unit = component?.conversion?.unit ?? component?.unit
  const limits = options.limits ? { limits: options.limits } : {}

  function addressOf(frame: number, options: object) {
    refuseChoice(options, 'frame')
    const at = planes[frame]
    if (at) {
      checkImage({ width, height, type, channels: components.length || 1 }, limits.limits)
      return { dataset: 0, ...(Object.keys(at).length ? { at } : {}) }
    }
    throw new ImageError(
      'INVALID_INPUT',
      `This DICOM has no frame ${frame}. Use a number from 0 to ${planes.length - 1}.`,
    )
  }

  return {
    frames: frames as readonly DicomFrame[],
    /** The windows that the file suggests, the most important first. */
    windows,
    /** The unit of the values, such as `HU` in a CT. */
    ...(unit ? { unit } : {}),
    /** Technical tags by their DICOM keyword. Nothing here names the patient. */
    tags,

    async toImage(frame: number, options: DicomImageOptions = {}): Promise<Picture> {
      const { signal: own, window: chosen, ...recipe } = options
      const address = addressOf(frame, recipe)
      if (tags.PhotometricInterpretation === 'PALETTE COLOR' && shownWith !== 'color-table')
        throw new ImageError(
          'UNSUPPORTED_OPERATION',
          'This DICOM has a color palette that is not read, so a picture would have wrong colors. "values" gives the palette numbers.',
        )
      if (chosen && (recipe.range !== undefined || recipe.stored))
        throw new ImageError('INVALID_INPUT', 'Set "window" without "range" and "stored".')
      const plain = !chosen && recipe.range === undefined
      const old = shownWith === undefined && plain && !recipe.stored
      const shown = chosen ?? (old ? frames[frame]?.window : undefined)
      const picture = await pictureOf(
        file,
        { ...recipe, ...address, ...(shown ? { range: rangeOf(shown) } : {}) },
        { signal: life.during(own), ...limits },
      )
      const notes: string[] = []
      if (shown)
        notes.push(
          `Shown with window center ${shown.center} and width ${shown.width}${chosen ? '' : ', the first window of the file'}.`,
        )
      if (shown?.function === 'SIGMOID')
        notes.push('The window has a SIGMOID curve. The picture uses a straight line.')
      if (old && metadata.voiPresetConflict !== undefined)
        notes.push(
          'Each frame has its own window, and PureJsImage 0.30.0 does not read them. Update it, or set "window".',
        )
      if (table && !(plain && shownWith === 'window'))
        notes.push(
          'The file has a table for its values. It is not applied. These are stored numbers.',
        )
      return { ...picture, notes: [...notes, ...picture.notes] }
    },

    /** The values in their unit, row by row, as one typed array. */
    async values(frame: number, options: DicomValueOptions = {}): Promise<Values> {
      const { signal: own, ...choice } = options
      const address = addressOf(frame, choice)
      const signal = life.during(own)
      return openImage(file, { ...choice, ...address, ...limits, signal }).pixels({ signal })
    },

    close: life.close,
  }
}

export async function* toImages(
  input: FileInput,
  options: DicomImagesOptions = {},
  openPath?: OpenPath,
) {
  const { frames, signal, limits, ...recipe } = options
  const dicom = await open(
    input,
    { ...(signal ? { signal } : {}), ...(limits ? { limits } : {}) },
    openPath,
  )
  try {
    for (const frame of frames ?? dicom.frames.map(({ frame }) => frame))
      yield { frame, ...(await dicom.toImage(frame, recipe)) }
  } finally {
    dicom.close()
  }
}
