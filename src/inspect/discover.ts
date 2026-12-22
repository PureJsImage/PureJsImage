import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type { ImageCodec, ImageMetadata } from '../codec.ts'
import { isTiff } from '../codecs/tiff-signature.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedFormat } from '../errors.ts'
import type { GeoRasterDocument, GeoRasterReader } from '../geo/readers/index.ts'
import { worldFileNames } from '../geo/readers/world-file-names.ts'
import { type RecognizedInputFormat, recognizeInputFormat } from '../input-format.ts'
import { resolveLimits, validateInputSize } from '../limits.ts'
import type { ReaderIndexEntry } from '../scientific/browser-reader-index.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReaderDescriptor,
} from '../scientific/reader.ts'
import { photoCandidates } from '../scientific/reader-signatures.ts'
import { type ImageSource, readExactly } from '../source.ts'
import type { TiffDirectory } from '../tiff/types.ts'
import { geoExtensions } from './geo-extensions.generated.ts'
import { imageCodec } from './image-codec.ts'
import type { Inspection, InspectionLimits } from './types.ts'

export interface PhotoMetadata extends ImageMetadata {
  readonly animation?: NonNullable<Inspection['image']>['animation']
  readonly decodedBytes?: number
  readonly decoderBytes?: number
  readonly unsupportedPreview?: string
}

export interface Photo {
  kind: 'image'
  metadata: PhotoMetadata
  codec: ImageCodec
  source: ImageSource
  native?: { reader: string; components: number; open: () => Promise<ScientificDocument> }
}

export type Opened =
  | Photo
  | {
      kind: 'native'
      document: ScientificDocument | GeoRasterDocument
      /** TIFF Orientation tags other than 1, by dataset ID. */
      orientations?: ReadonlyMap<string, number>
    }

export interface Discovery {
  limits: Required<InspectionLimits>
  recognized?: RecognizedInputFormat
  candidates: string[]
  selected?: Pick<ScientificReaderDescriptor, 'id' | 'format' | 'version'>
  /** What the caller must know about an input that opened. */
  note?: string
}

async function image(
  context: ScientificOpenContext,
  header: Uint8Array,
  state: Discovery,
  codec: ImageCodec,
): Promise<Photo> {
  const { source } = context.primary
  // For dual-purpose files the canvas limits apply to preview. They must
  // not prevent a native point or region read from the same document.
  const dual = codec.format === 'tiff' || codec.format === 'jp2'
  const limits = resolveLimits(dual ? { maxInputBytes: state.limits.maxInputBytes } : state.limits)
  validateInputSize(source.size, limits)
  if (header.length < codec.minimumBytes || !codec.detect(header))
    throw invalidInput('Invalid image signature')
  if (!state.selected || dual)
    state.selected = {
      id: `purejsimage/codecs/${codec.format}`,
      format: state.recognized?.name ?? codec.format,
      version: '1',
    }
  const options = context.signal ? { signal: context.signal } : {}
  if (codec.format === 'jpegxl') {
    const { jpegXlMetadata } = await import('./jpegxl.ts')
    const metadata = await jpegXlMetadata(source, { limits, ...options })
    return { kind: 'image', source, codec, metadata }
  }
  const metadata = await codec.metadata(source, limits, options)
  if (codec.format === 'png') {
    // The validated IHDR distinguishes stored alpha from tRNS. Allow a filter byte per
    // scanline, including up to four passes through a single row in Adam7.
    const type = header[25]
    const channels = type === 6 ? 4 : type === 2 ? 3 : type === 4 ? 2 : 1
    const stride = Math.ceil((metadata.width * channels * (metadata.bitDepth ?? 8)) / 8)
    const filters = header[28] === 1 ? Math.min(metadata.width, 4) : 1
    const decodedBytes = (stride + filters) * metadata.height
    return { kind: 'image', source, codec, metadata: { ...metadata, decodedBytes } }
  }
  return { kind: 'image', source, codec, metadata }
}

// The fallback readers wrap these same codecs. Avoid loading their scientific
// adapters on a positive image signature, while still probing radiometric JPEG.
async function selectReader(
  context: ScientificOpenContext,
  candidates: readonly ReaderIndexEntry[],
  recognized: RecognizedInputFormat | undefined,
) {
  const format = recognized?.registeredFormat
  const ordinary = candidates.find((entry) => entry.id === `purejsimage/${format}`)
  if (
    ordinary &&
    recognized &&
    format &&
    !context.readerId &&
    ['jpeg', 'png', 'bmp', 'webp'].includes(format)
  ) {
    let direct = candidates.length === 1
    if (
      !direct &&
      format === 'jpeg' &&
      !context.primary.name?.toLowerCase().endsWith('.mrxs') &&
      candidates.every(({ id }) =>
        ['purejsimage/jpeg', 'purejsimage/flir', 'purejsimage/mirax'].includes(id),
      )
    ) {
      const { probeFlir } = await import('../scientific/formats/flir-fff.ts')
      direct = (await probeFlir(context)).confidence === 0
    }
    if (direct) {
      const codec = await imageCodec(format)
      if (codec) return { reader: { ...ordinary, format: recognized.name }, codec }
    }
  }
  const { loadScientificBrowserReader } = await import('../scientific/browser-reader-index.ts')
  const readers = await Promise.all(
    candidates.map(async (item) => {
      // Keep stored samples, and report the coordinates that place them.
      if (item.id === 'purejsimage/netcdf4') {
        const { createNetcdf4Reader } = await import('../scientific/readers/netcdf4.ts')
        return createNetcdf4Reader({ coordinates: true })
      }
      if (item.id === 'purejsimage/zarr') {
        const { createZarrReader } = await import('../scientific/readers/zarr.ts')
        return createZarrReader({ arrayPaths: 'listed', coordinates: true })
      }
      return loadScientificBrowserReader(item.id)
    }),
  )
  throwIfAborted(context.signal)
  const { ScientificReaderRegistry } = await import('../scientific/reader.ts')
  const registry = new ScientificReaderRegistry(readers)
  const { reader } = await registry.detect(context)
  return { reader, registry }
}

async function openGeo(
  reader: GeoRasterReader,
  context: ScientificOpenContext,
  state: Discovery,
): Promise<Opened> {
  state.selected = reader.descriptor
  const document = await reader.open(context)
  const { pixelSpace, metadata, reader: identity } = document
  if (document.datasets.length || !pixelSpace?.datasets.length) return { kind: 'native', document }
  // The arrays are readable. Only a regular grid that places them on a map is missing.
  state.note = 'The file gives no regular map grid, so its arrays are read by pixel index.'
  if (pixelSpace.datasets[0]?.id === 'palette')
    state.note += ' The samples are palette indexes, not brightness.'
  return {
    kind: 'native',
    document: {
      reader: identity,
      format: document.format,
      metadata,
      datasets: pixelSpace.datasets,
      openDataset: (id, options) => pixelSpace.openDataset(id, options),
      close: () => document.close?.(),
    },
  }
}

// The scientific NetCDF reader opens NetCDF-4 only. MINC files also use the classic container, so
// the geo reader gets a classic file only when no scientific reader confirms it.
const isClassicNetCdf = (header: Uint8Array) =>
  new TextDecoder().decode(header.subarray(0, 3)) === 'CDF'

const geoReaders = async () => (await import('./geo.generated.ts')).geoCandidates

async function geoByHint(context: ScientificOpenContext, state: Discovery, extension: string) {
  if (!geoExtensions.includes(` ${extension} `)) return
  // The default scientific TIFF, ENVI and NetCDF-4 paths already inspect these
  // containers. An extension does not establish georeferencing.
  const choices = (await geoReaders()).filter(
    (item) =>
      item.extensions.includes(extension) &&
      !/\/(?:geotiff|world-file|geozarr|envi|netcdf4?)$/u.test(item.id),
  )
  if (!choices.length) return
  let best: GeoRasterReader | undefined
  let confidence = 0
  let tie = false
  for (const item of choices) {
    throwIfAborted(context.signal)
    state.candidates.push(item.id)
    const reader = await item.load()
    const probe = await reader.probe(context)
    if (probe.confidence > confidence) {
      best = reader
      confidence = probe.confidence
      tie = false
    } else if (probe.confidence === confidence && confidence > 0) tie = true
  }
  if (tie) throw unsupportedFormat('Geo reader detection is ambiguous')
  if (best) return openGeo(best, context, state)
}

function picturePage(page: TiffDirectory) {
  const { photometric, samplesPerPixel, bitsPerSample, sampleFormats } = page
  // Retain the scientific scale for byte gray and RGB(A). For indexed,
  // packed and other color models, plain scan DPI need not block display.
  const scaled =
    bitsPerSample[0] === 8 &&
    ((photometric <= 1 && samplesPerPixel === 1) || photometric === 2) &&
    (page.getTagInfo?.(282) || page.getTagInfo?.(283))
  return (
    !scaled &&
    !page.subIfds.length &&
    bitsPerSample.every((bits) => bits < 16) &&
    sampleFormats.every((format) => format === 1) &&
    ((photometric <= 1 && samplesPerPixel <= 2) ||
      (photometric === 2 && (samplesPerPixel === 3 || samplesPerPixel === 4)) ||
      (photometric === 3 && samplesPerPixel === 1) ||
      (photometric === 5 && samplesPerPixel === 4) ||
      ((photometric === 6 || photometric === 8) && samplesPerPixel === 3)) &&
    ![286, 287, 33550, 33922, 34264, 34735, 34736, 34737, 42112, 42113, 50844].some((tag) =>
      page.getTagInfo?.(tag),
    )
  )
}

async function tiffPicture(
  context: ScientificOpenContext,
  header: Uint8Array,
  state: Discovery,
  open: () => Promise<ScientificDocument>,
): Promise<Opened> {
  const { tiffCodec, openTiffDocument, createTiffProfileRegistry, defaultTiffCalibrationProfiles } =
    await import('../codec-entries/tiff.ts')
  let document: ScientificDocument
  try {
    document = await open()
  } catch (error) {
    // The raster reader cannot represent packed samples. Check the directories
    // before falling back so a failed stack or map never becomes a plain photo.
    if (!(error instanceof ImageError) || error.code !== 'UNSUPPORTED_OPERATION') throw error
    const tiff = await openTiffDocument(
      context.primary.source,
      context.signal ? { signal: context.signal } : {},
    )
    if (!tiff.topLevelDirectories.every(picturePage)) throw error
    const profiles = createTiffProfileRegistry(defaultTiffCalibrationProfiles)
    const { matches, failures } = await profiles.detect(tiff)
    if (failures.length || matches.some(({ id }) => id !== 'standard-tiff-calibration')) throw error
    return image(context, header, state, tiffCodec)
  }
  const { getTiffScientificDocumentBridge } = await import('../scientific/readers/tiff-bridge.ts')
  const pages = getTiffScientificDocumentBridge(document)?.document.topLevelDirectories
  const descriptor = document.datasets[0]?.descriptor
  if (
    document.datasets.length !== 1 ||
    !descriptor ||
    !pages?.every(picturePage) ||
    descriptor.components.at(-1)?.associatedAlpha ||
    descriptor.levels.length !== 1 ||
    descriptor.spatialReference ||
    descriptor.axes.some((axis) => !['x', 'y', 'page'].includes(axis.id)) ||
    (document.metadata.calibrationProfile &&
      document.metadata.calibrationProfile !== 'standard-tiff-calibration') ||
    document.metadata.calibrationWarning ||
    document.metadata.calibrationDetectionFailures ||
    (pages[0]?.photometric !== 5 &&
      [2, 4].includes(descriptor.components.length) &&
      descriptor.components.at(-1)?.kind !== 'alpha')
  )
    return tiffArray(document, state)
  const reader = state.selected
  let photo: Photo
  try {
    photo = await image(context, header, state, tiffCodec)
  } catch (error) {
    // Color metadata (for example a missing palette) can be unreadable
    // even when the native samples are intact.
    throwIfAborted(context.signal)
    if (!(error instanceof ImageError)) throw error
    // The samples of a gray or RGB picture can be shown as they are, so read a large one by region.
    const plain = pages.every(({ photometric }) => photometric === 1 || photometric === 2)
    if (error.code === 'LIMIT_EXCEEDED' && !plain) throw error
    if (reader) state.selected = reader
    return tiffArray(document, state)
  }
  for (const page of pages) {
    // JPEG decoders expand chroma. In byte strips or tiles, the raster
    // reader requires a complete YCbCr triple per pixel (TIFF defaults to 2x2).
    if (page.photometric !== 6 || [6, 7, 33003, 33005].includes(page.compression)) continue
    const sampling = await page.getTag(530, { maxBytes: 8 })
    if (sampling?.kind !== 'numbers' || sampling.values[0] !== 1 || sampling.values[1] !== 1)
      return photo
  }
  photo.native = {
    reader: document.reader.id,
    components: descriptor.components.length,
    open: async () => document,
  }
  return photo
}

/** An array of samples can be a turned picture too. Maps keep their stored rows. */
async function tiffArray(document: ScientificDocument, state: Discovery): Promise<Opened> {
  const { getTiffScientificDocumentBridge } = await import('../scientific/readers/tiff-bridge.ts')
  const orientations = new Map<string, number>()
  for (const { datasetId, pages } of getTiffScientificDocumentBridge(document)?.datasets ?? []) {
    if (document.datasets.find(({ id }) => id === datasetId)?.descriptor.spatialReference) continue
    const found = new Set<number>()
    for (const { levels } of pages) {
      const directory = levels[0]?.directory
      const tag = directory?.getTagInfo?.(274) && (await directory.getTag(274, { maxBytes: 8 }))
      const value = tag?.kind === 'numbers' ? (tag.values[0] ?? 1) : 1
      found.add(value > 1 && value <= 8 ? value : 1)
    }
    const [orientation = 1, ...others] = found
    if (others.length)
      state.note = 'The pages have different Orientation tags, so pixels are read as stored.'
    else if (orientation !== 1) orientations.set(datasetId, orientation)
  }
  return { kind: 'native', document, ...(orientations.size ? { orientations } : {}) }
}

const geoJp2Id = [
  0xb1, 0x4b, 0xf8, 0xbd, 0x08, 0x3d, 0x4b, 0x43, 0xa5, 0xae, 0x8c, 0xd7, 0xd5, 0xa6, 0xce, 0x03,
]

async function jp2Picture(context: ScientificOpenContext) {
  const { source, name } = context.primary
  const { describeContainer } = await import('../codecs/jpeg2000-metadata.ts')
  const container = await describeContainer(source, resolveLimits())
  if (
    container.captureResolution ||
    container.signed.some(Boolean) ||
    container.bitDepths.some((bits) => bits > 8) ||
    (!container.palette && container.colorSpace === 'sycc')
  )
    return false
  if (name && /\.jp2$/iu.test(name)) {
    for (const suffix of ['.j2w', '.jp2w', '.wld']) {
      const member = await context.companions?.resolve(
        { kind: 'relative-name', name: name.slice(0, -4) + suffix },
        context.signal ? { signal: context.signal } : {},
      )
      if (member) return false
    }
  }
  // GeoJP2 and GMLJP2 carry map information outside the image header.
  const { createIsobmffReader } = await import('../codecs/isobmff.ts')
  const reader = createIsobmffReader(source, 'JP2')
  for (const box of await reader.boxes(0, source.size)) {
    if (box.type === 'uuid') {
      const id = await readExactly(source, box.contentStart - 16, 16)
      if (id.every((v, i) => geoJp2Id[i] === v)) return false
    }
    if (box.type === 'asoc') {
      for (const child of await reader.boxes(box.contentStart, box.end)) {
        if (
          child.type === 'lbl ' &&
          child.end - child.contentStart >= 8 &&
          new TextDecoder().decode(await readExactly(source, child.contentStart, 8)) === 'gml.data'
        )
          return false
      }
    }
  }
  return true
}

/**
 * A reader does not confirm a file whose directory is missing. The container itself declares
 * where its directory or its end is, so opening the container gives the reason.
 */
async function checkCutOff(source: ImageSource, header: Uint8Array, options: AbortOptions) {
  const signal = options.signal ? { signal: options.signal } : {}
  try {
    if (isTiff(header)) await (await import('../tiff/index.ts')).openTiffDocument(source, signal)
    else if (header[0] === 0x89 && header[1] === 0x48)
      await (await import('../scientific/formats/hdf5.ts')).openHdf5FileLayer(source, signal)
  } catch (error) {
    if (!(error instanceof ImageError) || error.code === 'TRUNCATED_INPUT') throw error
  }
}

export async function discover(
  context: ScientificOpenContext,
  header: Uint8Array,
  companionNames: string[],
  state: Discovery,
): Promise<Opened> {
  const { name } = context.primary
  const { readerId } = context
  const extension = name?.match(/\.([^./]+)$/u)?.[1]?.toLowerCase() ?? ''
  const recognized = recognizeInputFormat(header)
  if (recognized) state.recognized = recognized
  const format = recognized?.registeredFormat
  if (format === 'heif') throw unsupportedFormat('HEIF needs explicit opt-in outside inspection')
  if (readerId?.startsWith('purejsimage/codecs/')) {
    const codec = await imageCodec(readerId.slice('purejsimage/codecs/'.length))
    if (!codec) throw unsupportedFormat('Unknown image codec')
    return image(context, header, state, codec)
  }
  if (readerId?.startsWith('purejsimage/geo/')) {
    const entry = (await geoReaders()).find((item) => item.id === readerId)
    if (!entry) throw unsupportedFormat('Unknown geo reader')
    state.candidates = [readerId]
    return openGeo(await entry.load(), context, state)
  }
  if (!readerId && format && !['jpeg', 'png', 'bmp', 'webp', 'jp2', 'tiff'].includes(format)) {
    const codec = await imageCodec(format)
    if (codec) return image(context, header, state, codec)
  }
  if (
    !readerId &&
    !recognized &&
    extension &&
    !/^\s*ENVI[\r\n]/u.test(new TextDecoder().decode(header.subarray(0, 32)))
  ) {
    const geo = await geoByHint(context, state, extension)
    if (geo) return geo
  }
  const photo =
    !readerId && format && (!name || extension) && !companionNames.length
      ? photoCandidates(header, format, extension)
      : undefined
  const candidates =
    photo ??
    (await import('../scientific/browser-reader-index.ts')).candidateReaders({
      header,
      companionNames,
      ...(name ? { name } : {}),
      ...(readerId ? { readerId } : {}),
    })
  if (candidates.length > 20) throw limitExceeded('Narrow the reader selection')
  state.candidates.push(...candidates.map((item) => item.id))
  const selected = await selectReader(context, candidates, recognized).catch(
    async (error: unknown) => {
      const unknown = error instanceof ImageError && error.code === 'UNSUPPORTED_FORMAT'
      if (unknown) await checkCutOff(context.primary.source, header, context)
      if (readerId || !unknown || !isClassicNetCdf(header)) throw error
    },
  )
  if (!selected) {
    const entry = (await geoReaders()).find((item) => item.id === 'purejsimage/geo/netcdf')
    if (!entry) throw unsupportedFormat('Classic NetCDF has no reader')
    state.candidates.push(entry.id)
    return openGeo(await entry.load(), context, state)
  }
  const { reader, registry, codec } = selected
  state.selected = reader
  if (
    !readerId &&
    name &&
    /^.+\.(?:jpe?g?|tiff?|png)$/iu.test(name) &&
    ['purejsimage/jpeg', 'purejsimage/png', 'purejsimage/tiff'].includes(reader.id)
  ) {
    for (const candidate of worldFileNames(name)) {
      const member = await context.companions?.resolve(
        { kind: 'relative-name', name: candidate },
        context.signal ? { signal: context.signal } : {},
      )
      if (!member) continue
      const sidecar = (await geoReaders()).find((item) => item.id === 'purejsimage/geo/world-file')
      if (sidecar) {
        state.candidates.push(sidecar.id)
        return openGeo(await sidecar.load(), context, state)
      }
    }
  }
  // Avoid constructing a decoder (or opening every frame) for a metadata query.
  if (codec) return image(context, header, state, codec)
  const open = () => registry.open({ ...context, readerId: reader.id })
  if (reader.id === 'purejsimage/tiff') {
    if (!readerId) return tiffPicture(context, header, state, open)
  } else if (reader.id === 'purejsimage/jp2') {
    // Opening the scientific adapter reads the entire codestream. Defer
    // that work until an operation actually requests native samples.
    if (!readerId && (await jp2Picture(context))) {
      const { jpeg2000Codec } = await import('../codec-entries/jpeg2000.ts')
      const photo = await image(context, header, state, jpeg2000Codec)
      photo.native = { reader: reader.id, components: photo.metadata.channels ?? 1, open }
      return photo
    }
  } else {
    const fallback = await imageCodec(reader.id.replace(/^purejsimage\//u, ''))
    if (fallback) return image(context, header, state, fallback)
  }
  const document = await open()
  const { missingArrays, omittedArrays } = document.metadata
  const notes = []
  if (typeof missingArrays === 'number')
    notes.push(`Arrays that the group lists but that were not found: ${missingArrays}.`)
  if (typeof omittedArrays === 'number')
    notes.push(
      `Arrays left out because they hold text, true or false, single values or nothing: ${omittedArrays}.`,
    )
  if (notes.length) state.note = notes.join(' ')
  return { kind: 'native', document }
}

// The message of a reader can include arbitrary data. A limit is reported by its known name only.
function limitMessage(error: ImageError, state: Discovery) {
  const field = error.message.match(/\b(maxInputBytes|maxPixels|maxDecodedBytes) is \d+$/u)?.[1]
  if (field === 'maxInputBytes' || field === 'maxPixels' || field === 'maxDecodedBytes')
    return `The image exceeds ${field} (${state.limits[field]}). Use a smaller source or raise ${field} in limits.`
  if (
    state.selected?.id === 'purejsimage/codecs/jpegxl' &&
    error.message.includes('maxCodestreamBytes')
  )
    return 'The JPEG XL codestream exceeds 256 MiB. Use a smaller file or the JPEG XL API with an explicit maxCodestreamBytes.'
  const fixed = error.message.match(/exceeds (maxWidth|maxHeight|maxFrames) (\d+)$/u)
  if (fixed)
    return `The image exceeds ${fixed[1]} (${fixed[2]}). Use a smaller source or a shorter animation.`
  if (state.selected?.id === 'purejsimage/ptu')
    return 'Opening PTU indexes every record. Review maxMetadataBytes and maxMetadataReads in "limits", or choose a smaller input.'
  if (error.message.startsWith('Measurement metadata')) {
    const key = error.message.includes('read count') ? 'maxMetadataReads' : 'maxMetadataBytes'
    return `Reading the header exceeds ${key} (${state.limits[key]}). Specify a reader or raise ${key} in limits.`
  }
  return 'The reader reached its size or work limit. Try a smaller source or choose a reader explicitly.'
}

const longestReason = 240

/**
 * What the reader says about the file, as one short line. It can quote text of the file, so it holds
 * no control characters and no marks that change the direction of the text around it.
 */
function reasonOf({ message }: ImageError) {
  const line = message
    .slice(0, 4 * longestReason)
    .replace(/[\p{C}\p{Z}]+/gu, ' ')
    .trim()
    .replace(/\.$/u, '')
  const letters = [...line]
  const short =
    letters.length > longestReason ? `${letters.slice(0, longestReason - 1).join('')}…` : line
  return short && ` Reason: ${short}.`
}

export function failure(error: unknown, state: Discovery) {
  const recognized = state.recognized
  if (recognized?.registeredFormat === 'heif')
    return {
      status: 'recognized',
      code: 'EXPLICIT_OPT_IN',
      message:
        'HEIF/HEIC requires a separate experimental codec and an explicit licensing decision.',
    } as const
  if (!(error instanceof ImageError))
    return {
      status: 'unreadable',
      code: 'READ_FAILED',
      message: 'Could not read the input. Check access and retry.',
    } as const
  if (error.code === 'LIMIT_EXCEEDED')
    return {
      status: 'limit-exceeded',
      code: error.code,
      message: limitMessage(error, state),
    } as const
  if (/ambiguous|multiple .*companion/iu.test(error.message)) {
    if (/companion|sibling/iu.test(error.message))
      return {
        status: 'ambiguous',
        code: 'MULTIPLE_COMPANIONS',
        message: 'Select exactly one matching companion in the same folder.',
      } as const
    return {
      status: 'ambiguous',
      code: 'CHOOSE_READER',
      message: 'Choose one of the candidate readers explicitly with "reader".',
    } as const
  }
  if (
    /companion.*(?:missing|required|not found)|(?:missing|requires).*companion|missing.*\.ibd|unresolved external OME-TIFF/iu.test(
      error.message,
    )
  ) {
    return {
      status: 'missing-companion',
      code: 'MISSING_COMPANION',
      message:
        state.selected?.id === 'purejsimage/imzml'
          ? 'Supply the same-stem .ibd file containing the matching UUID.'
          : state.selected?.id === 'purejsimage/ome-tiff'
            ? 'Select the other OME-TIFF files referenced by the image metadata.'
            : 'Add the required companion in the same folder and inspect again.',
    } as const
  }
  if (/^Symbolic links cannot supply/u.test(error.message))
    return {
      status: 'missing-companion',
      code: 'MISSING_COMPANION',
      message: 'A companion file is a symbolic link. Put the real file in the same folder.',
    } as const
  if (/^Zarr metadata .+ is missing$/u.test(error.message))
    return {
      status: 'missing-companion',
      code: 'MISSING_COMPANION',
      message:
        'The store metadata names an array that was not found. Select the whole store folder.',
    } as const
  if (error.code === 'UNSUPPORTED_OPERATION' || error.code === 'UNSUPPORTED_FORMAT') {
    if (state.selected)
      return {
        status: 'unsupported',
        code: 'UNSUPPORTED_PROFILE',
        message: `This reader cannot open the selected layout.${reasonOf(error)}`,
      } as const
    if (recognized && !recognized.malformedMessage)
      return {
        status: 'recognized',
        code: 'SIGNATURE_ONLY',
        message: 'The header is recognized. No reader confirmed this profile.',
      } as const
    if (!recognized)
      return {
        status: 'unsupported',
        code: 'UNKNOWN_FORMAT',
        message:
          'No reader confirmed this input. Supply its original name, companions or a reader.',
      } as const
  }
  if (error.code === 'TRUNCATED_INPUT')
    return {
      status: 'malformed',
      code: error.code,
      message: 'The file is cut off. It ends before the data that it declares. Copy it again.',
    } as const
  return {
    status: 'malformed',
    code: 'INVALID_INPUT',
    message: `The file is incomplete or inconsistent with the selected format.${reasonOf(error)}`,
  } as const
}
