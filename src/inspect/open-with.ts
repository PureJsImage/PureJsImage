import { throwIfAborted } from '../abort.ts'
import { type ImageCodec, sourceFacts } from '../codec.ts'
import { ImageError, invalidInput, unsupportedFormat } from '../errors.ts'
import type { GeoRasterReader } from '../geo/readers/index.ts'
import { resolveLimits, validateInputSize } from '../limits.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificProbeResult,
} from '../scientific/reader.ts'
import type { Discovery, Opened, Photo } from './discover.ts'

/** Open a picture with one codec. */
export async function image(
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
  const facts = codec[sourceFacts]?.picture
  if (facts) return { kind: 'image', source, codec, metadata: await facts(source, limits, options) }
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

/** Open a map with its reader. */
export async function openGeo(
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

interface Candidate<Reader> {
  readonly id: string
  load(): Promise<Reader>
}

/** The reader that is most sure about the file. Nothing when every reader refuses it. */
export async function bestReader<
  Reader extends { probe(context: ScientificOpenContext): Promise<ScientificProbeResult> },
>(
  readers: readonly Candidate<Reader>[],
  context: ScientificOpenContext,
  state: Discovery,
): Promise<Reader | undefined> {
  let best: Reader | undefined
  let confidence = 0
  let tie = false
  for (const item of readers) {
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
  if (tie) throw unsupportedFormat('Reader detection is ambiguous')
  return best
}

/** An array of samples can be a turned picture too. Maps keep their stored rows. */
export async function tiffArray(document: ScientificDocument, state: Discovery): Promise<Opened> {
  const { getTiffScientificDocumentBridge } = await import('../scientific/readers/tiff-bridge.ts')
  if (document.datasets.some((d) => d.descriptor.metadata?.modisVegetation === true))
    state.note =
      'NASA gives a multiplier of 0.0001 for this MODIS vegetation index. The file records the divisor 10000.'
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

/** The arrays of a scientific file, with a note about the ones that are left out. */
export function openedArrays(document: ScientificDocument, state: Discovery): Opened {
  const { missingArrays, omittedArrays } = document.metadata
  const notes = []
  if (
    document.reader.id === 'purejsimage/jp2' &&
    document.datasets[0]?.descriptor.spatialReference?.crs.name === 'JP2 map'
  )
    notes.push('This JP2 has map information that the reader cannot place on a grid.')
  if (typeof missingArrays === 'number')
    notes.push(`Arrays that the group lists but that were not found: ${missingArrays}.`)
  if (typeof omittedArrays === 'number')
    notes.push(
      `Arrays left out because they hold text, true or false, single values or nothing: ${omittedArrays}.`,
    )
  if (notes.length) state.note = notes.join(' ')
  return { kind: 'native', document }
}

export async function tiffPicture(
  context: ScientificOpenContext,
  header: Uint8Array,
  state: Discovery,
  open: () => Promise<ScientificDocument>,
  tiffCodec: ImageCodec,
): Promise<Opened> {
  const { getTiffScientificDocumentBridge, picturePage, pictureFailures } = await import(
    '../scientific/readers/tiff-bridge.ts'
  )
  let document: ScientificDocument
  try {
    document = await open()
  } catch (error) {
    if (!(error instanceof ImageError) || !pictureFailures.get(error)?.every(picturePage))
      throw error
    return image(context, header, state, tiffCodec)
  }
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
