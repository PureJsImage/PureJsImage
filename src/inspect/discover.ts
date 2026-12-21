import { throwIfAborted } from '../abort.ts'
import type { ImageCodec, ImageMetadata } from '../codec.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedFormat } from '../errors.ts'
import type { GeoRasterDocument, GeoRasterReader } from '../geo/readers/index.ts'
import { worldFileNames } from '../geo/readers/world-file-names.ts'
import { type RecognizedInputFormat, recognizeInputFormat } from '../input-format.ts'
import { defaultImageLimits, validateInputSize } from '../limits.ts'
import {
  candidateScientificBrowserReaders,
  loadScientificBrowserReader,
} from '../scientific/browser-reader-catalog.ts'
import {
  type ScientificDocument,
  type ScientificOpenContext,
  type ScientificReaderDescriptor,
  ScientificReaderRegistry,
} from '../scientific/reader.ts'
import type { ImageSource } from '../source.ts'
import { geoCandidates } from './geo.generated.ts'

export type Opened =
  | { kind: 'image'; metadata: ImageMetadata; codec: ImageCodec; source: ImageSource }
  | { kind: 'native'; document: ScientificDocument | GeoRasterDocument }

export interface Discovery {
  recognized?: RecognizedInputFormat
  candidates: string[]
  selected?: Pick<ScientificReaderDescriptor, 'id' | 'format' | 'version'>
}

async function imageCodec(format: string): Promise<ImageCodec | undefined> {
  switch (format) {
    case 'jpeg':
      return (await import('../codec-entries/jpeg.ts')).jpegCodec
    case 'png':
      return (await import('../codec-entries/png.ts')).pngCodec
    case 'bmp':
      return (await import('../codec-entries/bmp.ts')).bmpCodec
    case 'webp':
      return (await import('../codec-entries/webp.ts')).webpCodec
    case 'gif':
      return (await import('../codec-entries/gif.ts')).gifCodec
    case 'ico':
      return (await import('../codec-entries/ico.ts')).icoCodec
    case 'avif':
      return (await import('../codec-entries/avif.ts')).avifCodec
    case 'hdr':
      return (await import('../codec-entries/hdr.ts')).hdrCodec
    case 'netpbm':
      return (await import('../codec-entries/netpbm.ts')).netpbmCodec
    case 'tga':
      return (await import('../codec-entries/tga.ts')).tgaCodec
    case 'qoi':
      return (await import('../codec-entries/qoi.ts')).qoiCodec
    default:
      return undefined
  }
}

async function image(
  context: ScientificOpenContext,
  header: Uint8Array,
  state: Discovery,
  codec: ImageCodec,
): Promise<Opened> {
  const { source } = context.primary
  validateInputSize(source.size, defaultImageLimits)
  if (header.length < codec.minimumBytes || !codec.detect(header))
    throw invalidInput('Invalid image signature')
  state.selected ??= {
    id: `purejsimage/codecs/${codec.format}`,
    format: state.recognized?.name ?? codec.format,
    version: '1',
  }
  const metadata = await codec.metadata(
    source,
    defaultImageLimits,
    context.signal ? { signal: context.signal } : {},
  )
  return { kind: 'image', source, codec, metadata }
}

async function openGeo(
  reader: GeoRasterReader,
  context: ScientificOpenContext,
  state: Discovery,
): Promise<Opened> {
  state.selected = reader.descriptor
  return { kind: 'native', document: await reader.open(context) }
}

async function geoByHint(context: ScientificOpenContext, state: Discovery, extension: string) {
  // The default scientific TIFF, ENVI and NetCDF paths already inspect these
  // containers. An extension does not establish georeferencing.
  const choices = geoCandidates.filter(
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
    const entry = geoCandidates.find((item) => item.id === readerId)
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
  const candidates = candidateScientificBrowserReaders({
    header,
    companionNames,
    ...(name ? { name } : {}),
    ...(readerId ? { readerId } : {}),
  })
  if (candidates.length > 20) throw limitExceeded('Narrow the reader selection')
  state.candidates.push(...candidates.map((item) => item.id))
  const readers = await Promise.all(candidates.map((item) => loadScientificBrowserReader(item.id)))
  throwIfAborted(context.signal)
  const registry = new ScientificReaderRegistry(readers)
  const { reader } = await registry.detect(context)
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
      const sidecar = geoCandidates.find((item) => item.id === 'purejsimage/geo/world-file')
      if (sidecar) {
        state.candidates.push(sidecar.id)
        return openGeo(await sidecar.load(), context, state)
      }
    }
  }
  // Avoid constructing a decoder (or opening every frame) for a metadata query.
  const codec = await imageCodec(reader.id.replace(/^purejsimage\//u, ''))
  if (codec) return image(context, header, state, codec)
  const document = await registry.open({ ...context, readerId: reader.id })
  return { kind: 'native', document }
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
      message:
        state.selected?.id === 'purejsimage/ptu'
          ? 'Opening PTU indexes every record. Review the file size and the metadata byte budget in --limits, or choose a smaller input.'
          : 'A reader or read budget was exceeded. Try an explicit reader or a smaller selection.',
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
      message: 'Choose one of the candidate readers explicitly with --reader.',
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
  if (error.code === 'UNSUPPORTED_OPERATION' || error.code === 'UNSUPPORTED_FORMAT') {
    if (state.selected)
      return {
        status: 'unsupported',
        code: 'UNSUPPORTED_PROFILE',
        message: 'This reader cannot open the selected layout.',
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
  return {
    status: 'malformed',
    code: error.code === 'TRUNCATED_INPUT' ? 'TRUNCATED_INPUT' : 'INVALID_INPUT',
    message: 'The file is incomplete or inconsistent with the selected format.',
  } as const
}
