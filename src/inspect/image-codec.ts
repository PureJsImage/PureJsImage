import type { ImageCodec } from '../codec.ts'
import { isTiff } from '../codecs/tiff-signature.ts'
import { unsupportedOperation } from '../errors.ts'
import { pdfStart } from '../input-format.ts'
import type { ScientificOpenContext, ScientificReader } from '../scientific/reader.ts'
import type { Discovery } from './discover.ts'
import type { FileOpener, Formats } from './formats.ts'

interface Entry {
  codec?: () => Promise<ImageCodec>
  reader?: 'fallback' | 'samples'
  worldFile?: boolean
  array?: () => Promise<ScientificReader>
  opener?: (context?: ScientificOpenContext) => Promise<FileOpener | undefined>
  matches?: (header: Uint8Array, state: Discovery, explicit: boolean) => boolean
}

const webpCodec = async () => (await import('../codec-entries/webp.ts')).webpCodec

/** The decoder of WebP tiles loads with the first tile. */
export const embeddedCodecs: readonly ImageCodec[] = [
  {
    format: 'webp',
    mimeTypes: [],
    minimumBytes: 0,
    detect: () => false,
    metadata: async (...input) => (await webpCodec()).metadata(...input),
    async createDecoder(...input) {
      const { createDecoder } = await webpCodec()
      if (!createDecoder) throw unsupportedOperation('WebP tiles need a decoder')
      return createDecoder(...input)
    },
  },
]

/** Only facts needed before loading a format. Explicit opt-in codecs have no loader here. */
const entries: Readonly<Record<string, Entry>> = {
  jpeg: {
    codec: async () => (await import('../codec-entries/jpeg.ts')).jpegCodec,
    reader: 'fallback',
    worldFile: true,
  },
  tiff: {
    codec: async () =>
      (await import('../codecs/tiff-input.ts')).createTiffInput({ embeddedCodecs }, true),
    reader: 'samples',
    worldFile: true,
  },
  jp2: {
    codec: async () => (await import('../codec-entries/jpeg2000.ts')).jpeg2000Codec,
    reader: 'samples',
  },
  jpegxl: { codec: async () => (await import('../codec-entries/jpegxl.ts')).jpegxlCodec },
  png: {
    codec: async () => (await import('../codec-entries/png.ts')).pngCodec,
    reader: 'fallback',
    worldFile: true,
  },
  bmp: {
    codec: async () => (await import('../codec-entries/bmp.ts')).bmpCodec,
    reader: 'fallback',
  },
  webp: {
    codec: webpCodec,
    reader: 'fallback',
  },
  gif: { codec: async () => (await import('../codec-entries/gif.ts')).gifCodec },
  ico: { codec: async () => (await import('../codec-entries/ico.ts')).icoCodec },
  avif: { codec: async () => (await import('../codec-entries/avif.ts')).avifCodec },
  hdr: { codec: async () => (await import('../codec-entries/hdr.ts')).hdrCodec },
  netpbm: { codec: async () => (await import('../codec-entries/netpbm.ts')).netpbmCodec },
  tga: { codec: async () => (await import('../codec-entries/tga.ts')).tgaCodec },
  psd: { codec: async () => (await import('../codec-entries/psd.ts')).psdCodec },
  qoi: { codec: async () => (await import('../codec-entries/qoi.ts')).qoiCodec },
  gsf: { array: async () => (await import('../scientific/readers/gsf.ts')).gsfReader },
  npy: { array: async () => (await import('../scientific/readers/npy.ts')).npyReader },
  nrrd: { array: async () => (await import('../scientific/readers/nrrd.ts')).nrrdReader },
  dng: {
    matches: (header, _state, explicit) => explicit || isTiff(header),
    async opener(context) {
      // Only the tag probe is needed for an ordinary TIFF.
      if (context) {
        const { isDng } = await import('../scientific/formats/dng/header.ts')
        if (!(await isDng(context.primary.source, context))) return
      }
      return (await import('../scientific/readers/dng.ts')).dngReader
    },
  },
  pdf: {
    matches: (header, state) =>
      state.recognized?.name === 'PDF' ||
      (!state.recognized && !state.stray && pdfStart(header) > 0),
    opener: async () => (await import('../readers/pdf.ts')).pdfReader,
  },
  exr: {
    matches: (h, _state, explicit) =>
      explicit || (h[0] === 118 && h[1] === 47 && h[2] === 49 && h[3] === 1),
    opener: async () => (await import('../scientific/readers/exr.ts')).exrReader,
  },
}
export const entryOf = (format: string) =>
  Object.hasOwn(entries, format) ? entries[format] : undefined
export const arrayExtension = (extension: string) =>
  extension === 'nhdr' || !!entryOf(extension)?.array
export const openers = Object.entries(entries).filter(([, entry]) => entry.opener)
export const imageCodec: Formats['codec'] = async (format, route) => {
  const entry = entryOf(format)
  if (!route || (entry?.reader === 'samples') === (route === 'samples')) return entry?.codec?.()
}

/** Every built-in codec and reader. */
export const allFormats: Formats = {
  codec: imageCodec,
  discover: async () => (await import('./discover.ts')).discover,
}
