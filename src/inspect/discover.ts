import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type { ImageCodec, ImageMetadata } from '../codec.ts'
import { isTiff } from '../codecs/tiff-signature.ts'
import { ImageError, limitExceeded, unsupportedFormat } from '../errors.ts'
import type { GeoRasterDocument } from '../geo/readers/index.ts'
import { worldFileNames } from '../geo/readers/world-file-names.ts'
import { pdfStart, type RecognizedInputFormat, recognizeInputFormat } from '../input-format.ts'
import type { ReaderIndexEntry } from '../scientific/browser-reader-index.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../scientific/reader.ts'
import { photoCandidates, signatureMatches } from '../scientific/reader-signatures.ts'
import type { ImageSource } from '../source.ts'
import { geoExtensions } from './geo-extensions.generated.ts'
import { imageCodec } from './image-codec.ts'
import { bestReader, image, openedArrays, openGeo, tiffPicture } from './open-with.ts'
import type { Pictures } from './pictures.ts'
import type { suggest } from './suggest.ts'
import type { InspectedDataset, Inspection, InspectionLimits } from './types.ts'

export interface PhotoMetadata extends ImageMetadata {
  readonly dngNote?: string
  readonly animation?: NonNullable<Inspection['image']>['animation']
  readonly decodedBytes?: number
  readonly decoderBytes?: number
  readonly unsupportedPreview?: string
  /** What the caller must know about a file that opened. */
  readonly note?: string
  /** What the pixels leave out, as one sentence. */
  readonly notDrawn?: () => Promise<string | undefined>
  /** Set when the file holds more pictures, such as layers. */
  readonly pictures?: Pictures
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
      dng?: import('../scientific/formats/dng/header.ts').Dng['info']
      pdf?: import('../readers/pdf.ts').PdfSelection
      document: ScientificDocument | GeoRasterDocument
      /** TIFF Orientation tags other than 1, by dataset ID. */
      orientations?: ReadonlyMap<string, number>
    }

export interface Discovery {
  /** Only a report needs it, so a table or a picture does not load it. */
  suggest?: (...input: Parameters<typeof suggest>) => Promise<ReturnType<typeof suggest>>
  limits: Required<InspectionLimits>
  recognized?: RecognizedInputFormat
  candidates: string[]
  selected?: Pick<ScientificReaderDescriptor, 'id' | 'format' | 'version'>
  /** What the caller must know about an input that opened. */
  note?: string
  /** Why nothing opened the input, when only some codecs and readers are there. */
  missing?: string
  /** What the input is when it is no image at all. */
  stray?: string | undefined
  /** Describe an ENVI header without its data file. */
  headerOnly?: (context: ScientificOpenContext) => Promise<HeaderOnly>
}

export interface HeaderOnly {
  readonly dataset: InspectedDataset
  readonly reader: ScientificReaderDescriptor
}

// Small arrays with a single signature can load their reader without the index of every format.
// Keep the same probe, limits and open path as the full index.
async function arrayReader(header: Uint8Array) {
  const [match, other] = signatureMatches(header)
  if (other || match?.length !== 1) return
  switch (match[0]) {
    case 'purejsimage/gsf':
      return (await import('../scientific/readers/gsf.ts')).gsfReader
    case 'purejsimage/nrrd':
      return (await import('../scientific/readers/nrrd.ts')).nrrdReader
    case 'purejsimage/npy':
      return (await import('../scientific/readers/npy.ts')).npyReader
  }
}

async function indexedReaders(candidates: readonly ReaderIndexEntry[]) {
  const { loadScientificBrowserReader } = await import('../scientific/browser-reader-index.ts')
  return Promise.all(candidates.map(({ id }) => loadScientificBrowserReader(id)))
}

// The fallback readers wrap these same codecs. Avoid loading their scientific
// adapters on a positive image signature, while still probing radiometric JPEG.
async function selectReader(
  context: ScientificOpenContext,
  candidates: readonly ReaderIndexEntry[],
  recognized: RecognizedInputFormat | undefined,
  array: ScientificReader | undefined,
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
  const [{ forImages, ScientificReaderRegistry }, readers] = await Promise.all([
    import('../scientific/reader.ts'),
    array ? [array] : indexedReaders(candidates),
  ])
  throwIfAborted(context.signal)
  const registry = new ScientificReaderRegistry(readers.map(forImages))
  const { reader } = await registry.detect(context)
  return { reader, registry }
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
  const best = await bestReader(choices, context, state)
  if (best) return openGeo(best, context, state)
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
  state.suggest = async (...input) => (await import('./suggest.ts')).suggest(...input)
  const { name } = context.primary
  const { readerId } = context
  const extension = name?.match(/\.([^./]+)$/u)?.[1]?.toLowerCase() ?? ''
  const recognized = recognizeInputFormat(header)
  if (recognized) state.recognized = recognized
  else state.stray = (await import('./stray.ts')).strayFile(header)
  if (!readerId || readerId === 'purejsimage/dng') {
    if (
      readerId ||
      (isTiff(header) &&
        (await (
          await import('../scientific/formats/dng/header.ts')
        ).isDng(context.primary.source, context)))
    ) {
      const { openDng, dngReaderDescriptor } = await import('../scientific/readers/dng.ts')
      state.selected = dngReaderDescriptor
      state.candidates = [dngReaderDescriptor.id]
      const result = await openDng(context)
      state.note =
        'Use openImage(file) for the camera preview or a developed picture. Use openImage({ file, dataset: 0 }) for sensor values.'
      return { kind: 'native', ...result }
    }
    const cr2 = isTiff(header) && header[8] === 67 && header[9] === 82 && header[10] === 2
    if (
      cr2 ||
      (/^(cr2|cr3|nef|nrw|arw|raf|rw2|orf|pef|srw)$/u.test(extension) &&
        (!recognized || isTiff(header) || extension === 'cr3'))
    ) {
      state.missing = `${cr2 ? 'CR2' : extension.toUpperCase()} camera raw files need a camera converter. Export DNG or JPEG first.`
      throw unsupportedFormat(state.missing)
    }
  }
  const pdf = recognized?.name === 'PDF' || (!recognized && !state.stray && pdfStart(header) > 0)
  if (pdf && (!readerId || readerId === 'purejsimage/pdf')) {
    const { readPdf, pdfReaderDescriptor } = await import('../readers/pdf.ts')
    state.selected = pdfReaderDescriptor
    const opened = await readPdf(context, state.limits)
    if (opened.pdf.report.rebuilt)
      state.note = 'The reader rebuilt damaged PDF tables. Check the page and figure numbers.'
    return opened
  }
  state.headerOnly = async (context) => (await import('./envi-header.ts')).enviHeader(context)
  const format = recognized?.registeredFormat
  if (format === 'heif') throw unsupportedFormat('HEIF needs explicit opt-in outside inspection')
  if (readerId?.startsWith('purejsimage/codecs/')) {
    if (
      readerId === 'purejsimage/codecs/dng' ||
      readerId === 'purejsimage/codecs/dng-raw' ||
      readerId === 'purejsimage/codecs/dng-preview'
    ) {
      state.selected = { id: readerId, format: 'DNG', version: '1' }
      return image(
        context,
        header,
        state,
        (await import('../scientific/formats/dng/display.ts')).dngDisplay(
          readerId.endsWith('-raw') ? 'raw' : readerId.endsWith('-preview') ? 'preview' : 'auto',
        ),
      )
    }
    if (readerId === 'purejsimage/codecs/exr')
      return image(
        context,
        header,
        state,
        (await import('../scientific/formats/exr/display.ts')).exrDisplay,
      )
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
  const array =
    readerId === 'purejsimage/exr' ||
    (!readerId && header[0] === 118 && header[1] === 47 && header[2] === 49 && header[3] === 1)
      ? (await import('../scientific/readers/exr.ts')).exrReader
      : !readerId &&
          !recognized &&
          !companionNames.length &&
          (!name || ['gsf', 'nrrd', 'nhdr', 'npy'].includes(extension))
        ? await arrayReader(header)
        : undefined
  const candidates = array
    ? [array.descriptor]
    : (photo ??
      (await import('../scientific/browser-reader-index.ts')).candidateReaders({
        header,
        companionNames,
        ...(name ? { name } : {}),
        ...(readerId ? { readerId } : {}),
      }))
  if (candidates.length > 20) throw limitExceeded('Narrow the reader selection')
  state.candidates.push(...candidates.map((item) => item.id))
  const selected = await selectReader(context, candidates, recognized, array).catch(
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
    if (!readerId) {
      const { tiffCodec } = await import('../codec-entries/tiff.ts')
      return tiffPicture(context, header, state, open, tiffCodec)
    }
  } else if (reader.id === 'purejsimage/jp2') {
    if (
      !readerId &&
      (await (await import('../scientific/formats/jp2-map.ts')).jp2Picture(context))
    ) {
      const { jpeg2000Codec } = await import('../codec-entries/jpeg2000.ts')
      const photo = await image(context, header, state, jpeg2000Codec)
      photo.native = { reader: reader.id, components: photo.metadata.channels ?? 1, open }
      return photo
    }
  } else {
    const fallback = await imageCodec(reader.id.replace(/^purejsimage\//u, ''))
    if (fallback) return image(context, header, state, fallback)
  }
  return openedArrays(await open(), state)
}
