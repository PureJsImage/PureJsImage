import { throwIfAborted } from '../abort.ts'
import type { MeasurementReads } from '../analysis/measurements/source.ts'
import type { DecodeDamage, ImageCodec } from '../codec.ts'
import { sourceFacts } from '../codec.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { halfFloat } from '../float16.ts'
import {
  createImageLibraryForPlatform,
  type Image,
  type ImageLibrary,
  type ImagePlatform,
} from '../image-core.ts'
import { checkedTolerance } from '../input-keys.ts'
import { type DrawnPage, isDrawnPage } from '../picture.ts'
import { rasterSampleBytes, swapSampleBytes } from '../sample-bytes.ts'
import { resolveScientificPlaneComponents } from '../scientific/dataset.ts'
import { stretchColor16 } from '../scientific/formats/jp2-colors.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import { reverseRows, storesSouthFirst } from '../scientific/north-up.ts'
import type { ScientificPalette } from '../scientific/palettes.ts'
import { sampleDisplay } from '../scientific/sample-display.ts'
import { hasAssociatedAlpha, straighten } from '../scientific/straight-alpha.ts'
import type { ImageInput } from '../source.ts'
import { readNotes, selectedSamples } from './component.ts'
import { axisKey, unitField } from './describe.ts'
import { discover } from './discover.ts'
import { displayPicture } from './display-picture.ts'
import { pageInput } from './drawn-page.ts'
import {
  checkComponent,
  checkedRegion,
  checkFrame,
  fixedPhotoAxes,
  noPhotoPlane,
  pageMessage,
  photoGeometry,
} from './geometry.ts'
import { InspectionError, type Session, withInput } from './inspect.ts'
import { displayPlane, imageConstraint, imageLimits } from './limits.ts'
import { pictureAt } from './pictures.ts'
import {
  choose,
  fixedChoices,
  type NativeSelection,
  planeAxes,
  type Selection,
  type SelectionOptions,
  selectPlane,
} from './selection.ts'
import { type SheetCell, sheetGrid } from './sheet.ts'

export interface PreviewOptions extends SelectionOptions {
  /** Fit inside these bounds without enlarging. Defaults to 512 by 512. */
  readonly width?: number
  readonly height?: number
  readonly format?: 'jpeg' | 'png'
  readonly quality?: number
  readonly palette?: ScientificPalette
  /**
   * Values of black and white, in the unit of the data. Without it, a window of the file is used, or
   * percentiles 1 and 99 of a sample. `auto` always takes the percentiles.
   */
  readonly range?: readonly [number, number] | 'auto'
  readonly contactSheet?: boolean | { readonly axis?: string; readonly count?: number }
}

export type DisplayPolicy =
  | { readonly method: 'image'; readonly orientation: number; readonly alpha: 'preserve' | 'white' }
  | {
      readonly method: 'rgb'
      readonly alpha: 'preserve' | 'white'
      readonly sampling?: 'nearest'
      readonly flipY?: true
    }
  | {
      readonly method: 'percentile' | 'explicit'
      readonly sampling?: 'nearest'
      /**
       * The file stores its southern row first, so the picture shows the last row at the top.
       * Regions and points still count rows in file order.
       */
      readonly flipY?: true
      /** The values of the first and the last color, in `unit`. */
      readonly min: number
      readonly max: number
      readonly palette: ScientificPalette
      readonly unit?: string
      readonly missing: 'black'
      readonly low?: number
      readonly high?: number
      readonly samples?: number
      readonly finite?: number
    }

export interface PreviewPanel extends SheetCell {
  readonly label: string
  readonly selection: Selection
  readonly display?: DisplayPolicy
  readonly missing?: 'NO_VALID_SAMPLES' | 'UNREADABLE_PLANE'
}

export interface PreviewResult {
  readonly damage?: DecodeDamage
  readonly notes?: readonly string[]
  readonly schemaVersion: 1
  readonly width: number
  readonly height: number
  readonly bytes: Uint8Array
  readonly mimeType: 'image/jpeg' | 'image/png'
  readonly reader: string
  readonly selection?: Selection
  readonly display?: DisplayPolicy
  readonly sheet?: {
    readonly normalization: 'independent' | 'shared'
    readonly cells: readonly PreviewPanel[]
  }
  readonly reads: MeasurementReads
  readonly metadataReads?: MeasurementReads
}

export type PreviewPlatform = ImagePlatform<ImageInput, Uint8Array>
type Library = ImageLibrary<ImageInput, Uint8Array>
type DisplayImage = Image<ImageInput, Uint8Array>
interface Bounds {
  width: number
  height: number
}

function outputBounds(options: PreviewOptions) {
  const width = options.width ?? 512
  const height = options.height ?? 512
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 4096))
    throw invalidInput('Preview bounds must be positive integers up to 4096 per side')
  if (options.format !== undefined && options.format !== 'png' && options.format !== 'jpeg')
    throw invalidInput('Choose png or jpeg')
  if (
    options.quality !== undefined &&
    (options.format !== 'jpeg' ||
      !Number.isInteger(options.quality) ||
      options.quality < 1 ||
      options.quality > 100)
  )
    throw invalidInput('JPEG quality must be an integer from 1 to 100')
  if (
    options.range !== undefined &&
    options.range !== 'auto' &&
    (!Array.isArray(options.range) ||
      options.range.length !== 2 ||
      !options.range.every(Number.isFinite) ||
      options.range[0] >= options.range[1])
  )
    throw invalidInput('Select two increasing finite display endpoints, or "auto"')
  return { width, height }
}

const outputCodec = async (format: 'png' | 'jpeg') =>
  format === 'jpeg'
    ? (await import('../codec-entries/jpeg.ts')).jpegCodec
    : (await import('../codec-entries/png.ts')).pngCodec

export const previewLibrary = async (platform: PreviewPlatform, format: 'png' | 'jpeg') =>
  createImageLibraryForPlatform([await outputCodec(format)], platform)

const fitPreview = (image: DisplayImage, bounds: Bounds, target?: Bounds, size?: Bounds) =>
  target
    ? image.resize({ ...target, fit: 'fill' })
    : size && size.width <= bounds.width && size.height <= bounds.height
      ? image
      : image.resize({ ...bounds, fit: 'inside', withoutEnlargement: true })

async function encode(image: DisplayImage, options: PreviewOptions) {
  const jpeg = options.format === 'jpeg'
  const output = jpeg
    ? image.flatten({ background: '#ffffff' }).jpeg({ quality: options.quality ?? 82 })
    : image.png()
  const { data, info } = await output.toBuffer({
    resolveWithObject: true,
    ...(options.signal ? { signal: options.signal } : {}),
  })
  return {
    width: info.width,
    height: info.height,
    bytes: data,
    mimeType: jpeg ? ('image/jpeg' as const) : ('image/png' as const),
  }
}

function alpha(options: PreviewOptions) {
  return options.format === 'jpeg' || options.contactSheet
    ? ('white' as const)
    : ('preserve' as const)
}

async function ordinary(
  session: Session,
  library: Library,
  options: PreviewOptions,
  bounds: Bounds,
) {
  if (session.opened.kind !== 'image') throw invalidInput('Expected a still image')
  const opened = pictureAt(session.opened, options.dataset)
  if (
    opened.native &&
    (options.range ||
      options.palette ||
      options.component !== undefined ||
      options.at ||
      options.channel !== undefined)
  ) {
    return {
      reader: opened.native.reader,
      ...(await nativePreview(session, library, options, bounds)),
    }
  }
  if (options.axes) throw fixedPhotoAxes()
  if (options.at || options.channel !== undefined || options.level !== undefined)
    throw noPhotoPlane(options)
  if (options.range || options.palette || options.contactSheet)
    throw invalidInput(
      'Leave out "range", "palette" and "contactSheet". They are for measured values, and this is an ordinary picture.',
    )
  const { frames = 1 } = opened.metadata
  const frame = options.frame ?? 0
  checkFrame(frame, frames)
  const { limits } = session.inspection
  if (opened.metadata.unsupportedPreview)
    throw unsupportedOperation(opened.metadata.unsupportedPreview)
  const issue = imageConstraint(opened.metadata, limits, opened.codec)
  if (issue) throw limitExceeded(issue)
  let image = await library.open(opened.source, {
    limits: imageLimits(limits, opened.codec),
    ...(options.tolerantDecoding !== undefined && {
      tolerantDecoding: checkedTolerance(options.tolerantDecoding),
    }),
    colorOutput: 'srgb',
    ...(opened.codec[sourceFacts]?.normalizeDepth && opened.metadata.hasAlpha
      ? { alphaOutput: 'straight' }
      : {}),
    ...(frames > 1 || opened.metadata.animation ? { frame } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  // TIFF pages may carry different orientation tags.
  const metadata =
    frame > 0 && opened.codec[sourceFacts]?.frameGeometry
      ? await image.metadata(options)
      : opened.metadata
  const { orientation, width, height, stored } = photoGeometry(metadata)
  const region = checkedRegion(options.region) ?? { x: 0, y: 0, width, height }
  if (region.x + region.width > width || region.y + region.height > height)
    throw invalidInput('Crop is outside the displayed image')
  if (options.region) image = image.crop(stored(region))
  const { component } = options
  if (component !== undefined) {
    checkComponent(component, metadata)
    if (component !== 0 && component !== 1 && component !== 2 && component !== 3)
      throw invalidInput('Choose a "component" from 0 through 3.')
    image = image.extractChannel(component)
  }
  const selection: Selection = {
    ...(component === undefined ? {} : { component }),
    dataset: options.dataset ?? 0,
    level: 0,
    axes: ['x', 'y'],
    region,
    fixed: frames > 1 ? [{ axis: 'frame', index: frame }] : [],
    defaults: [
      ...(!options.region ? ['region'] : []),
      ...(frames > 1 && options.frame === undefined ? ['frame'] : []),
    ],
  }
  const display: DisplayPolicy = { method: 'image', orientation, alpha: alpha(options) }
  const oriented = image.autoOrient()
  let fitted = fitPreview(oriented, bounds, undefined, region)
  // Preview pixels are display values. JPEG XL can carry non-byte-aligned color and alpha ranges.
  if (opened.codec[sourceFacts]?.normalizeDepth)
    fitted = fitted.convertPixelFormat({ format: opened.metadata.hasAlpha ? 'rgba8' : 'rgb8' })
  return { image: fitted, selection, display }
}

function planeLayout(native: NativeSelection, bounds: Bounds, maxBytes: number) {
  const { components, sampleType, capabilities } = native.dataset.descriptor
  const ranges = sampleDisplay.get(native.dataset.descriptor)?.ranges
  const signed = ranges && (sampleType === 'int16' || sampleType === 'int32')
  if (
    components.length !== 1 &&
    !(
      hasAssociatedAlpha(components) &&
      ['uint8', 'uint16', 'float16', 'float32', 'float64'].includes(sampleType)
    ) &&
    (!['red,green,blue', 'red,green,blue,alpha'].includes(components.map((c) => c.kind).join()) ||
      (!signed && !['uint8', 'uint16'].includes(sampleType)))
  )
    throw unsupportedOperation(
      'Export the native components. Their display colors are not defined.',
    )
  const pixelBytes = components.length * rasterSampleBytes(sampleType)
  const size = displayPlane(
    native.request,
    bounds,
    hasAssociatedAlpha(components)
      ? pixelBytes + 4 + (sampleType === 'float16' ? 2 * pixelBytes : 0)
      : pixelBytes,
    capabilities.regionReads,
    maxBytes,
    native.previewSize,
  )
  if (!size)
    throw limitExceeded(
      capabilities.regionReads
        ? 'The selected plane exceeds the preview row or working limit. Choose a smaller "region" or a coarser "level".'
        : 'This reader requires the entire plane. Choose a smaller source or a coarser "level".',
    )
  return { ...size, pixelBytes, maxBytes, ranges }
}

/** The colors or the window that a file has for a plane. The range counts in stored numbers. */
function fileDisplay(
  { dataset: { descriptor }, request }: NativeSelection,
  { range, palette, stored }: PreviewOptions,
) {
  const own = sampleDisplay.get(descriptor)
  if (!own) return
  const { colorTable, note } = own
  const notes = note ? [note] : []
  if (range) return { notes }
  if (colorTable && !palette && !stored) {
    const { first, colors } = colorTable
    return {
      table: true,
      colors,
      range: [first, first + Math.max(1, colors.length / 3 - 1)],
      notes,
    }
  }
  const window = own.window?.(request.fixedIndices)
  if (!window) return { notes }
  const [component] = resolveScientificPlaneComponents(descriptor, request.fixedIndices)
  const { scale, offset } = component?.conversion ?? { scale: 1, offset: 0 }
  // A scale of 0 gives every sample the same value. With a negative scale, stored numbers fall where
  // values rise, so a window of values does not fit them.
  if (!scale || (stored && scale < 0)) return { notes }
  const { curve } = window
  return {
    range: window.range.map((value) => (value - offset) / scale),
    ...(curve && !palette
      ? { colors: Uint8Array.from({ length: 3 * curve.length }, (_, i) => curve[(i / 3) | 0] ?? 0) }
      : {}),
    notes: [...notes, window.text],
  }
}

async function scientificImage(
  session: Session,
  library: Library,
  native: NativeSelection,
  options: PreviewOptions,
  layout: ReturnType<typeof planeLayout>,
): Promise<{ image: DisplayImage; display: DisplayPolicy; notes?: readonly string[] }> {
  const { components, sampleType } = native.dataset.descriptor
  if (components.length !== 1 && (options.palette || options.range))
    throw invalidInput('Apply a palette or range only to scalar samples')
  const { width, height, maxBytes, pixelBytes } = layout
  const sampled = layout.sampled
    ? await (await import('./sampling.ts')).sampleGrid(session, native, layout)
    : undefined
  const { dataset, request } = sampled ?? native
  const { x, y } = request
  const pixels = width * height
  const flipY = storesSouthFirst(dataset.descriptor, request.displayAxes, request.resolutionLevel)
  if (components.length === 1) {
    const { renderPreview, reversedColors, programRange } = await import('./display-range.ts')
    const palette = options.palette ?? 'grayscale'
    const range = options.range === 'auto' ? undefined : options.range
    const own = fileDisplay(native, options)
    const component = resolveScientificPlaneComponents(dataset.descriptor, request.fixedIndices)[0]
    // The renderer counts in stored numbers. A scale of 0 says nothing about them.
    const { scale, offset, unit } =
      !options.stored && component?.conversion?.scale
        ? component.conversion
        : { scale: 1, offset: 0, unit: component?.unit }
    const chosen = range?.map((value) => (value - offset) / scale) ?? own?.range
    const [min = 0, max = 0] = [...(chosen ?? [])].sort((a, b) => a - b)
    // The renderer draws a negative scale from high to low. `stored` asks for the numbers.
    const colors =
      options.stored && (component?.conversion?.scale ?? 1) < 0
        ? reversedColors(
            (await import('../scientific/palettes.ts')).scientificPaletteTable(palette),
          )
        : own?.colors
    // Channel summaries in programs use every value. Sampling here used to
    // give a different gray for the same OpenEXR pixel.
    const sameRange =
      !chosen &&
      !sampled &&
      session.opened.kind === 'native' &&
      session.opened.fullRange &&
      dataset.descriptor.noDataValue === undefined &&
      !dataset.descriptor.validRange &&
      !dataset.descriptor.noDataRange &&
      !dataset.descriptor.otherNoDataValues?.length &&
      maxBytes >= 4 * 1024 * 1024 + width * 16
        ? await programRange(dataset, request)
        : undefined
    const rendered = await renderPreview(dataset, {
      plane: request,
      x,
      y,
      width,
      height,
      palette,
      ...(colors ? { colors } : {}),
      range: sameRange
        ? { mode: 'explicit', min: sameRange.min, max: sameRange.max }
        : chosen
          ? { mode: 'explicit', min, max }
          : {
              mode: 'percentile',
              low: 1,
              high: 99,
              maxSamples: Math.max(2, Math.min(65536, Math.floor(maxBytes / 8))),
            },
    })
    const data = new Uint8Array(pixels * 3)
    let row = 0
    for await (const block of rendered.pixels) {
      try {
        throwIfAborted(options.signal)
        if (
          block.format !== 'rgb8' ||
          block.width !== width ||
          block.y !== y + row ||
          block.x !== x ||
          block.height !== 1
        )
          throw invalidInput('Incomplete scientific display row')
        const line = flipY ? height - 1 - row : row
        data.set(block.data.subarray(0, width * 3), line * width * 3)
        row++
      } finally {
        block.release?.()
      }
    }
    if (row !== height) throw invalidInput('Incomplete scientific display')
    const ends = [rendered.range.min, rendered.range.max]
      .map((count) => count * scale + offset)
      .sort((a, b) => a - b)
    const display: DisplayPolicy = {
      method: chosen ? 'explicit' : 'percentile',
      ...(sampled ? { sampling: 'nearest' } : {}),
      ...(flipY ? { flipY } : {}),
      min: range?.[0] ?? ends[0] ?? 0,
      max: range?.[1] ?? ends[1] ?? 0,
      palette,
      missing: 'black',
      ...unitField(unit),
      ...(!chosen
        ? {
            low: 1,
            high: 99,
            finite: sameRange?.total ?? rendered.finiteSamples,
            samples: sameRange?.total ?? rendered.sampledValues,
          }
        : {}),
    }
    return {
      image: library.fromRaw(data, { width, height, format: 'rgb8', ownership: 'borrow' }),
      display: own?.table
        ? {
            method: 'rgb' as const,
            alpha: alpha(options),
            ...(sampled ? { sampling: 'nearest' as const } : {}),
          }
        : display,
      ...(own?.notes.length ? { notes: own.notes } : {}),
    }
  }
  const data = sampled?.data ?? new Uint8Array(pixels * pixelBytes)
  if (!sampled) await copyNativePlane(dataset, request, data, width)
  if (flipY) reverseRows(data, width * pixelBytes)
  const deep = sampleType === 'uint16' || sampleType === 'int16' || sampleType === 'int32'
  const colors = deep
    ? new Uint16Array(data.buffer, data.byteOffset, pixels * components.length)
    : undefined
  if (colors) {
    swapSampleBytes(data, rasterSampleBytes(sampleType))
    if (layout.ranges) {
      const samples =
        sampleType === 'int16'
          ? new Int16Array(data.buffer, data.byteOffset, colors.length)
          : sampleType === 'int32'
            ? new Int32Array(data.buffer, data.byteOffset, colors.length)
            : colors
      stretchColor16(colors, components.length, Float64Array.from(layout.ranges.flat()), samples)
    }
  }
  if (hasAssociatedAlpha(components)) {
    const float = sampleType.startsWith('float')
    if (float) swapSampleBytes(data, rasterSampleBytes(sampleType))
    const samples =
      colors ??
      (sampleType === 'float16'
        ? Float32Array.from(new Uint16Array(data.buffer), halfFloat)
        : sampleType === 'float32'
          ? new Float32Array(data.buffer)
          : sampleType === 'float64'
            ? new Float64Array(data.buffer)
            : data)
    const n = components.length
    straighten(samples, n)
    if (n === 2 || float) {
      const rgba = new Uint8ClampedArray(pixels * 4)
      const scale = float ? 255 : deep ? 1 / 257 : 1
      for (let i = 0, at = 0; i < samples.length; i += n, at += 4) {
        const first = (samples[i] ?? 0) * scale
        rgba[at] = n === 2 && components[0]?.whiteIsZero ? 255 - first : first
        rgba[at + 1] = n === 2 ? (rgba[at] ?? 0) : (samples[i + 1] ?? 0) * scale
        rgba[at + 2] = n === 2 ? (rgba[at] ?? 0) : (samples[i + 2] ?? 0) * scale
        rgba[at + 3] = (samples[i + n - 1] ?? 0) * scale
      }
      return {
        image: library.fromRaw(new Uint8Array(rgba.buffer), {
          width,
          height,
          format: 'rgba8',
          alpha: 'straight',
          ownership: 'borrow',
        }),
        display: {
          method: 'rgb',
          alpha: alpha(options),
          ...(sampled ? { sampling: 'nearest' } : {}),
          ...(flipY ? { flipY } : {}),
        } satisfies DisplayPolicy,
      }
    }
  }
  const format = components.length === 4 ? (deep ? 'rgba16' : 'rgba8') : deep ? 'rgb16' : 'rgb8'
  const image = library.fromRaw(colors ?? data, {
    width,
    height,
    format,
    ownership: 'borrow',
    ...(components.length === 4 ? { alpha: 'straight' } : {}),
  })
  const display: DisplayPolicy = {
    method: 'rgb',
    alpha: alpha(options),
    ...(sampled ? { sampling: 'nearest' } : {}),
    ...(flipY ? { flipY } : {}),
  }
  return { image, display }
}

async function nativePreview(
  session: Session,
  library: Library,
  options: PreviewOptions,
  bounds: Bounds,
) {
  const dataset = await selectedSamples(session, options)
  const limit = session.inspection.limits.maxWorkingBytes
  if (!options.contactSheet) {
    const native = selectPlane(session, dataset, options, bounds)
    const layout = planeLayout(native, bounds, limit)
    const {
      image,
      display,
      notes = [],
    } = await scientificImage(session, library, native, options, layout)
    return {
      image: fitPreview(image, bounds, native.previewSize, layout),
      selection: native.selection,
      display,
      notes: [...notes, ...readNotes(native)],
    }
  }
  const sheet = options.contactSheet === true ? {} : options.contactSheet
  const axes = planeAxes(session, dataset.descriptor, options)
  const { fixed, available } = fixedChoices(dataset.descriptor, axes, options)
  const varying = available.filter((axis) => axis.length > 1 && !fixed.has(axis.id))
  const key = (axis: (typeof varying)[number]) =>
    axisKey(axis, dataset.descriptor.axes.indexOf(axis))
  const selected =
    sheet.axis === undefined
      ? varying.length === 1
        ? varying[0]
        : undefined
      : varying.find((axis) => key(axis) === sheet.axis)
  if (!selected)
    choose(
      session,
      'CHOOSE_PLANE',
      'Set "contactSheet.axis" to one varying axis. Fix the other axes with "at".',
    )
  const desired = sheet.count ?? 9
  if (!Number.isSafeInteger(desired) || desired < 2 || desired > 16)
    throw invalidInput('Choose 2 through 16 panels')
  const count = Math.min(selected.length, desired)
  const grid = sheetGrid(count, bounds.width, bounds.height, limit)
  const cells: PreviewPanel[] = []
  const notes = new Set<string>()
  let work = 0
  for (let cell = 0; cell < count; cell++) {
    throwIfAborted(options.signal)
    const index = Math.round((cell * (selected.length - 1)) / (count - 1))
    const label = `${key(selected)}=${index}`
    const native = selectPlane(
      session,
      dataset,
      { ...options, at: { ...options.at, [key(selected)]: index } },
      grid.bounds,
    )
    const { selection, request } = native
    const layout = planeLayout(native, grid.bounds, limit - grid.data.length)
    work += request.width * layout.height
    if (work > 67_108_864)
      throw limitExceeded('Reduce the number of planes or choose a smaller region')
    try {
      const { image, display } = await scientificImage(session, library, native, options, layout)
      for (const note of readNotes(native)) notes.add(note)
      const fitted =
        request.width < grid.bounds.width && request.height < grid.bounds.height
          ? image.resize({ ...grid.bounds, fit: 'inside', kernel: 'nearest' })
          : fitPreview(image, grid.bounds, native.previewSize)
      const panel = await fitted
        .flatten({ background: '#ffffff' })
        .convertPixelFormat({ format: 'rgb8' })
        .toRaw({ ...(options.signal ? { signal: options.signal } : {}) })
      cells.push({ ...grid.place(cell, panel), label, selection, display })
    } catch (error) {
      throwIfAborted(options.signal)
      if (
        !(error instanceof ImageError) ||
        error.code === 'LIMIT_EXCEEDED' ||
        error instanceof InspectionError
      )
        throw error
      cells.push({
        ...grid.place(cell),
        label,
        selection,
        missing: error.message.includes('no finite') ? 'NO_VALID_SAMPLES' : 'UNREADABLE_PLANE',
      })
    }
  }
  if (!cells.some((cell) => cell.display))
    throw unsupportedOperation('No selected plane could be displayed')
  const image = library.fromRaw(grid.data, { ...bounds, format: 'rgb8', ownership: 'borrow' })
  return {
    image,
    notes: [...notes],
    sheet: {
      normalization:
        options.range && options.range !== 'auto' ? ('shared' as const) : ('independent' as const),
      cells,
    },
  }
}

export async function previewWithPlatform(
  input: DrawnPage | ImageInput,
  options: PreviewOptions,
  platform: PreviewPlatform,
): Promise<PreviewResult> {
  const bounds = outputBounds(options)
  const execute = (session: Session) => previewIn(session, options, platform, bounds)
  return withInput(isDrawnPage(input) ? pageInput(input) : input, options, execute, discover)
}

export async function previewIn(
  session: Session,
  options: PreviewOptions,
  platform: PreviewPlatform,
  bounds = outputBounds(options),
): Promise<PreviewResult> {
  const { inspection } = session
  const codec = await outputCodec(options.format ?? 'png')
  const {
    image,
    notes: shown = [],
    ...result
  } = { notes: [], ...(await previewImage(session, options, platform, bounds, codec)) }
  const encoded = await encode(image, options)
  const { opened } = session
  const notes = [
    ...(image.damage ? [image.damage.message] : []),
    ...(opened.kind === 'native' && opened.sampleNote ? [opened.sampleNote] : []),
    ...shown,
  ]
  return {
    schemaVersion: 1,
    reader: inspection.reader?.id ?? '',
    ...result,
    ...(notes.length ? { notes } : {}),
    ...(image.damage && { damage: image.damage }),
    ...encoded,
    reads: session.meter.snapshot(),
    ...(inspection.reads ? { metadataReads: inspection.reads } : {}),
  }
}

/**
 * Let pixel consumers use the selected overview before compression. They need no `output` codec, and
 * without one an app in one file does not carry it.
 */
export async function previewImage(
  session: Session,
  options: PreviewOptions,
  platform: PreviewPlatform,
  bounds: Bounds,
  output?: ImageCodec,
) {
  const { inspection, opened } = session
  if (options.page !== undefined && !inspection.pdf) throw invalidInput(pageMessage)
  const display =
    options.range || options.palette || options.contactSheet
      ? undefined
      : await displayPicture(session, options)
  const photo = display ?? (opened.kind === 'image' ? opened : undefined)
  const input = photo && pictureAt(photo, options.dataset).codec
  const codecs = new Set([input, output].filter((codec) => codec !== undefined))
  const library = createImageLibraryForPlatform([...codecs], platform)
  if (!photo) return nativePreview(session, library, options, bounds)
  const result = await ordinary(
    display ? { ...session, opened: display } : session,
    library,
    options,
    bounds,
  )
  if (!display) return result
  const { format, displayId } = display.metadata
  return {
    ...result,
    ...(display.metadata.displayNote && { notes: [display.metadata.displayNote] }),
    reader: `purejsimage/codecs/${displayId ?? format}`,
  }
}
