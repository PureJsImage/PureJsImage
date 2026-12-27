import { throwIfAborted } from '../abort.ts'
import { type ImageCodec, sourceFacts } from '../codec.ts'
import { invalidInput, unsupportedFormat } from '../errors.ts'
import type { GeoRasterReader } from '../geo/readers/index.ts'
import { resolveLimits, validateInputSize } from '../limits.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificProbeResult,
  ScientificReader,
} from '../scientific/reader.ts'
import type { Discovery, Opened, Photo } from './discover.ts'
import type { FileOpener } from './formats.ts'
import { maxPages } from './limits.ts'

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
  const dual = codec[sourceFacts]?.measuredReader
  const limits = resolveLimits(
    dual
      ? {
          maxInputBytes: state.limits.maxInputBytes,
          ...(codec[sourceFacts]?.frameGeometry ? { maxFrames: maxPages } : {}),
        }
      : state.limits,
  )
  validateInputSize(source.size, limits)
  if (header.length < codec.minimumBytes || !codec.detect(header))
    throw invalidInput('Invalid image signature')
  if (!state.selected || dual)
    state.selected = {
      id: `purejsimage/codecs/${codec.format}`,
      format: state.recognized?.name ?? codec.format,
      version: codec.format === 'tiff' || codec.format === 'jpegxl' ? '2' : '1',
    }
  const options = context.signal ? { signal: context.signal } : {}
  const description = codec[sourceFacts]
  if (description?.limitMessage) state.limitMessage = description.limitMessage
  const facts = description?.picture
  if (facts) return { kind: 'image', source, codec, metadata: await facts(source, limits, options) }
  const metadata = await codec.metadata(source, limits, options)
  const decodedBytes = codec[sourceFacts]?.decodedBytes?.(metadata, header)
  if (decodedBytes !== undefined)
    return { kind: 'image', source, codec, metadata: { ...metadata, decodedBytes } }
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
  const { pixelSpace, metadata, datasets: maps, reader: identity } = document
  const arrays = pixelSpace?.datasets ?? []
  if (!pixelSpace || !arrays.length) return { kind: 'native', document, guide: reader.guide }
  // The arrays are readable. Only a regular grid that places them on a map is missing.
  if (!maps.length)
    state.note = `The file gives no regular map grid, so its arrays are read by pixel index.${document.note ? ` ${document.note}` : ''}`
  return {
    kind: 'native',
    guide: reader.guide,
    document: {
      reader: identity,
      format: document.format,
      metadata,
      // The only map stays the picture of a file that also holds bounds or a covariance.
      datasets: [
        ...(maps.length === 1 ? maps.map((map) => ({ ...map, role: 'main' as const })) : maps),
        ...arrays,
      ],
      openDataset: (id, options) =>
        (maps.some((map) => map.id === id) ? document : pixelSpace).openDataset(id, options),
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

/** Let a reader decide whether a picture also gives access to stored samples. */
export async function openSamples(
  reader: ScientificReader,
  context: ScientificOpenContext,
  header: Uint8Array,
  state: Discovery,
  open: () => Promise<ScientificDocument>,
  codec?: ImageCodec,
): Promise<Opened> {
  if (reader.openPicture) return reader.openPicture(context, header, state, open, codec)
  const document = await open()
  if (document.note) state.note = document.note
  return {
    kind: 'native',
    document,
    guide: reader.guide,
    ...(reader.fullRange ? { fullRange: true } : {}),
  }
}

export function openFile(reader: FileOpener, context: ScientificOpenContext, state: Discovery) {
  state.selected = reader.descriptor
  return reader.openFile(context, state)
}
