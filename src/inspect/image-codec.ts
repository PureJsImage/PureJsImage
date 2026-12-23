import type { ImageCodec } from '../codec.ts'
import { isTiff } from '../codecs/tiff-signature.ts'
import { pdfStart } from '../input-format.ts'
import type { ScientificReader } from '../scientific/reader.ts'
import type { Discovery } from './discover.ts'
import type { FileOpener, Formats } from './formats.ts'

interface Entry {
  codec?: () => Promise<ImageCodec>
  reader?: 'fallback' | 'samples'
  worldFile?: boolean
  array?: () => Promise<ScientificReader>
  opener?: () => Promise<FileOpener>
  matches?: (header: Uint8Array, state: Discovery) => boolean
}

/** Only facts needed before loading a format. Explicit opt-in codecs have no loader here. */
const entries: Readonly<Record<string, Entry>> = {
  jpeg: {
    codec: async () => (await import('../codec-entries/jpeg.ts')).jpegCodec,
    reader: 'fallback',
    worldFile: true,
  },
  tiff: {
    codec: async () => (await import('../codec-entries/tiff.ts')).tiffCodec,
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
    codec: async () => (await import('../codec-entries/webp.ts')).webpCodec,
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
    matches: isTiff,
    opener: async () => (await import('../scientific/readers/dng.ts')).dngReader,
  },
  pdf: {
    matches: (header, state) =>
      state.recognized?.name === 'PDF' ||
      (!state.recognized && !state.stray && pdfStart(header) > 0),
    opener: async () => (await import('../readers/pdf.ts')).pdfReader,
  },
  exr: {
    matches: (h) => h[0] === 118 && h[1] === 47 && h[2] === 49 && h[3] === 1,
    opener: async () => (await import('../scientific/readers/exr.ts')).exrReader,
  },
}
export const entryOf = (format: string) =>
  Object.hasOwn(entries, format) ? entries[format] : undefined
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
