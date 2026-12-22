import type { ImageCodec } from '../codec.ts'
import type { Formats } from './formats.ts'

/** Load one built-in codec. HEIF is never loaded here, because it needs an explicit choice. */
export async function imageCodec(format: string): Promise<ImageCodec | undefined> {
  switch (format) {
    case 'jpeg':
      return (await import('../codec-entries/jpeg.ts')).jpegCodec
    case 'tiff':
      return (await import('../codec-entries/tiff.ts')).tiffCodec
    case 'jp2':
      return (await import('../codec-entries/jpeg2000.ts')).jpeg2000Codec
    case 'jpegxl':
      return (await import('../codec-entries/jpegxl.ts')).jpegxlCodec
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
    case 'psd':
      return (await import('../codec-entries/psd.ts')).psdCodec
    case 'qoi':
      return (await import('../codec-entries/qoi.ts')).qoiCodec
    default:
      return undefined
  }
}

/** Every built-in codec and reader. */
export const allFormats: Formats = {
  codec: imageCodec,
  discover: async () => (await import('./discover.ts')).discover,
}
