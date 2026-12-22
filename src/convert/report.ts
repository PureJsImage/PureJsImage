import type { Change, ChangeCode } from '../programs/types.ts'
import type { Held } from './metadata.ts'

export const change = (code: ChangeCode, message: string): Change => ({ code, message })
/** 1234567 as "1,234,567". `toLocaleString` does the same, but adds 7 MiB in Node.js. */
export const count = (value: number) => String(value).replace(/\B(?=(?:\d{3})+$)/gu, ',')
export const plural = (value: number, word: string) =>
  `${count(value)} ${word}${value === 1 ? '' : 's'}`
export const dimensions = ({ width, height }: { width: number; height: number }) =>
  `${count(width)} x ${count(height)}`

const names: Readonly<Record<string, string>> = {
  jpeg: 'JPEG',
  png: 'PNG',
  webp: 'WebP',
  avif: 'AVIF',
  gif: 'GIF',
  tiff: 'TIFF',
  bmp: 'BMP',
  ico: 'ICO',
  jp2: 'JPEG 2000',
  jpegxl: 'JPEG XL',
  heif: 'HEIF',
  hdr: 'Radiance HDR',
  netpbm: 'Netpbm',
  tga: 'TGA',
  qoi: 'QOI',
}
export const formatName = (format: string) => names[format] ?? format.toUpperCase()

/** "a, b and c" */
export const listed = (items: readonly string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

/** EXIF, the color profile and XMP are never copied. Say which ones the file had. */
export function metadataChanges({ exif, icc, xmp, position }: Held): Change[] {
  const dropped = [
    ...(exif ? ['EXIF'] : []),
    ...(position ? ['the GPS position'] : []),
    ...(icc ? ['the ICC profile'] : []),
    ...(xmp ? ['XMP'] : []),
  ]
  const open = [
    ...(exif === undefined ? ['EXIF'] : []),
    ...(icc === undefined ? ['ICC'] : []),
    ...(xmp === undefined ? ['XMP'] : []),
  ]
  return [
    ...(dropped.length ? [change('METADATA_DROPPED', `Left out ${listed(dropped)}.`)] : []),
    ...(open.length
      ? [
          change(
            'METADATA_NOT_CHECKED',
            `Could not check if the file holds ${listed(open)}. The output has none.`,
          ),
        ]
      : []),
  ]
}
