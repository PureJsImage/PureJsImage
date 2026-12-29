import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type { ImageCodec, ImageMetadata } from '../codec.ts'
import { isTiff } from '../codecs/tiff-signature.ts'
import { ImageError, limitExceeded, unsupportedFormat } from '../errors.ts'
import type { GeoRasterDataset } from '../geo/contracts.ts'
import type { GeoRasterDatasetSummary, GeoRasterDocument } from '../geo/readers/index.ts'
import { hasWorldFileName, worldFileNames } from '../geo/readers/world-file-names.ts'
import { type RecognizedInputFormat, recognizeInputFormat, requiresOptIn } from '../input-format.ts'
import type { ReaderIndexEntry } from '../scientific/browser-reader-index.ts'
import type { ScientificDataset } from '../scientific/dataset.ts'
import type {
  ScientificDatasetSummary,
  ScientificDocument,
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../scientific/reader.ts'
import { photoCandidates, signatureMatches } from '../scientific/reader-signatures.ts'
import type { ImageSource } from '../source.ts'
import { geoExtensions } from './geo-extensions.generated.ts'
import { arrayExtension, entryOf, imageCodec, openers } from './image-codec.ts'
import { bestReader, image, openFile, openGeo, openSamples } from './open-with.ts'
import type { Pictures } from './pictures.ts'
import type { suggest } from './suggest.ts'
import type { InspectedDataset, Inspection, InspectionLimits } from './types.ts'

export interface PhotoMetadata extends ImageMetadata {
  readonly displayId?: string
  readonly displayNote?: string
  readonly displayChange?: import('../programs/types.ts').Change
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

/** Maps with their grid, followed by arrays of the same file that are read by pixel index. */
export type MapsAndArrays = Pick<GeoRasterDocument, 'reader' | 'format' | 'metadata' | 'close'> & {
  readonly datasets: readonly (GeoRasterDatasetSummary | ScientificDatasetSummary)[]
  openDataset(
    id: string,
    options?: Readonly<AbortOptions>,
  ): Promise<GeoRasterDataset | ScientificDataset>
}

export type Opened =
  | Photo
  | {
      kind: 'native'
      guide?: ReaderGuide | undefined
      fullRange?: boolean
      sampleNote?: string
      namedChannels?: { summary: string; rgb: boolean; display: boolean; single: boolean }
      dng?: import('../scientific/formats/dng/header.ts').Dng['info']
      pdf?: import('../readers/pdf.ts').PdfSelection
      document: ScientificDocument | GeoRasterDocument | MapsAndArrays
      /** The stored samples of the first dataset are the picture. Each of them can also be read alone. */
      samplesArePicture?: true
      /** TIFF Orientation tags other than 1, by dataset ID. */
      orientations?: ReadonlyMap<string, number>
    }

export interface ReaderGuide {
  readonly uncompressedRows?: boolean
  readonly verboseAxes?: boolean
  readonly tileRows?: number
  readonly pyramidRows?: number
  /** The names of the datasets say what they hold, such as the variables of a NetCDF file. */
  readonly names?: boolean
}

export interface Discovery {
  /** A conversion that asks only for a picture, without measured values. */
  pictureOnly?: boolean
  blob?: Blob
  /** A reader named in the full catalog exposes the axes as stored. */
  storedAxes?: boolean
  limitMessage?: (message: string) => string | undefined
  /** Only a report needs it, so a table or a picture does not load it. */
  suggest?: (...input: Parameters<typeof suggest>) => Promise<ReturnType<typeof suggest>>
  limits: Required<InspectionLimits>
  recognized?: RecognizedInputFormat
  signatureMessage?: string
  candidates: string[]
  selected?: Pick<ScientificReaderDescriptor, 'id' | 'format' | 'version'>
  /** What the caller must know about an input that opened. */
  note?: string
  /** Why nothing opened the input, when only some codecs and readers are there. */
  missing?: string
  /** What the input is when it is no image at all. */
  stray?: ReturnType<typeof import('./stray.ts').strayFile>
  /** Describe an ENVI header without its data file. */
  headerOnly?: (context: ScientificOpenContext) => Promise<HeaderOnly>
}

export interface HeaderOnly {
  readonly note?: string
  readonly dataset: InspectedDataset
  readonly reader: ScientificReaderDescriptor
}

// Small arrays with a single signature can load their reader without the index of every format.
// Keep the same probe, limits and open path as the full index.
async function arrayReader(header: Uint8Array) {
  const [match, other] = signatureMatches(header)
  if (other || match?.length !== 1) return
  return entryOf(match[0]?.slice('purejsimage/'.length) ?? '')?.array?.()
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
    entryOf(format)?.reader === 'fallback'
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
      const { probeFlir } = await import('../scientific/formats/flir-probe.ts')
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
  const available = readers.map(forImages)
  const registry = new ScientificReaderRegistry(available)
  const { reader } = await registry.detect(context)
  const implementation = available.find((item) => item.descriptor.id === reader.id)
  if (!implementation) throw unsupportedFormat('Unknown reader')
  return { reader, registry, implementation }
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
  given: ScientificOpenContext,
  header: Uint8Array,
  companionNames: string[],
  state: Discovery,
): Promise<Opened> {
  const context = isTiff(header) ? { ...given, ...(await import('./embedded-codecs.ts')) } : given
  state.suggest = async (...input) => (await import('./suggest.ts')).suggest(...input)
  const { name } = context.primary
  const { readerId } = context
  const extension = name?.match(/\.([^./]+)$/u)?.[1]?.toLowerCase() ?? ''
  const recognized = recognizeInputFormat(header)
  if (recognized) {
    state.recognized = recognized
    if (recognized.name === 'SVG')
      state.signatureMessage =
        'This is SVG. Import rasterizeSvg from purejsimage/svg and call await convert(rasterizeSvg(text), { format: "webp", width: 320 }).'
  } else state.stray = (await import('./stray.ts')).strayFile(header)
  const tiff = isTiff(header)
  const cr2 = tiff && header[8] === 67 && header[9] === 82 && header[10] === 2
  const camera =
    !readerId &&
    (cr2 ||
      (/^(cr2|cr3|nef|nrw|arw|raf|rw2|orf|pef|srw)$/u.test(extension) &&
        (!recognized || tiff || extension === 'cr3')))
  // A TIFF tag can confirm a supported camera file even under another extension.
  for (const [key, entry] of camera && !tiff ? [] : openers) {
    if (readerId && readerId !== `purejsimage/${key}`) continue
    if (!entry.matches?.(header, state, !!readerId)) continue
    const opener = await entry.opener?.(readerId ? undefined : context)
    if (opener) {
      // The full catalog lists scientific probes as candidates on failure.
      if ('probe' in opener) state.candidates.push(opener.descriptor.id)
      return openFile(opener, context, state)
    }
  }
  if (camera) {
    state.missing = `${cr2 ? 'CR2' : extension.toUpperCase()} camera raw files need a camera converter. Export DNG or JPEG first.`
    throw unsupportedFormat(state.missing)
  }
  state.headerOnly = async (context) => (await import('./envi-header.ts')).enviHeader(context)
  const format = recognized?.registeredFormat
  if (requiresOptIn(format))
    throw unsupportedFormat('HEIF needs explicit opt-in outside inspection')
  if (readerId?.startsWith('purejsimage/codecs/')) {
    const name = readerId.slice('purejsimage/codecs/'.length)
    const entry = entryOf(name.split('-')[0] ?? '')
    const opener = await entry?.opener?.()
    const codec = (await opener?.display?.(name, state)) ?? (await imageCodec(name))
    if (!codec) throw unsupportedFormat('Unknown image codec')
    return image(context, header, state, codec)
  }
  if (readerId?.startsWith('purejsimage/geo/')) {
    const entry = (await geoReaders()).find((item) => item.id === readerId)
    if (!entry) throw unsupportedFormat('Unknown geo reader')
    state.candidates = [readerId]
    return openGeo(await entry.load(), context, state)
  }
  if (!readerId && format && !entryOf(format)?.reader) {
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
    !readerId && !recognized && !companionNames.length && (!name || arrayExtension(extension))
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
    hasWorldFileName(name) &&
    entryOf(reader.id.slice('purejsimage/'.length))?.worldFile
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
  const key = reader.id.replace(/^purejsimage\//u, '')
  const fallback =
    selected.implementation.openPicture && readerId ? undefined : await imageCodec(key)
  if (fallback && !selected.implementation.openPicture)
    return image(context, header, state, fallback)
  if (readerId) state.storedAxes = true
  return openSamples(selected.implementation, context, header, state, open, fallback)
}
