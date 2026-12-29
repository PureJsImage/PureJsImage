import type { ImageMetadata } from '../codec.ts'
import type { Change, ChangeCode, OutputOptions, PictureFormat } from '../programs/types.ts'
import type { Held } from './metadata.ts'
import type { SeenRows } from './rows.ts'
import type { Box } from './size.ts'

export const change = (code: ChangeCode, message: string): Change => ({ code, message })
/** 1234567 as "1,234,567". `toLocaleString` does the same, but adds 7 MiB in Node.js. */
export const count = (value: number) => String(value).replace(/\B(?=(?:\d{3})+$)/gu, ',')
export const plural = (value: number, word: string) =>
  `${count(value)} ${word}${value === 1 ? '' : 's'}`
export const dimensions = ({ width, height }: { width: number; height: number }) =>
  `${count(width)} x ${count(height)}`

const names: Readonly<Record<string, string>> = {
  webp: 'WebP',
  'ome-tiff': 'OME-TIFF',
  'ome-zarr': 'OME-Zarr',
  hdr: 'Radiance HDR',
  netpbm: 'Netpbm',
  raw: 'pixel',
}
/** Readers of scientific files give a name that is written out already. */
export const formatName = (format: string) =>
  names[format] ??
  (/[A-Z ]/u.test(format) ? format : format.toUpperCase().replace('JPEGXL', 'JPEG XL'))

/** "a, b and c" */
export const listed = (items: readonly string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

/** Pictures next to the one that opens, which no output of ours can hold. */
export function extraPictures({ format, auxiliaryImages = 0 }: ImageMetadata): Change[] {
  if (!auxiliaryImages) return []
  const message =
    format === 'ico'
      ? `The file holds ${plural(auxiliaryImages, 'more version')} of the icon. The output has the largest one.`
      : `The file holds ${plural(auxiliaryImages, 'more picture')}, such as a gain map or a second view. The output leaves ${auxiliaryImages === 1 ? 'it' : 'them'} out.`
  return [change('PICTURES_DROPPED', message)]
}

export function outputLine(
  {
    format = 'png',
    quality,
    lossless,
  }: Pick<OutputOptions, 'quality' | 'lossless'> & { readonly format?: string },
  size: Box,
  length: number,
  planes?: number,
  frames?: number,
) {
  return `${formatName(format)}, ${dimensions(size)} pixels${planes ? `, ${count(planes)} planes` : ''}, ${count(length)} bytes${quality === undefined ? '' : `, quality ${quality}`}${lossless ? ', lossless' : ''}${frames ? `, ${count(frames)} frames` : ''}.`
}

/** Transparency lost when filling pixels or writing a GIF. */
export function alphaChanges(seen: SeenRows, format: PictureFormat, background?: string): Change[] {
  if (seen.transparent && (background || format === 'jpeg'))
    return [
      change('ALPHA_FLATTENED', `Transparent parts were filled with ${background ?? '#ffffff'}.`),
    ]
  return seen.partial && format === 'gif'
    ? [
        change(
          'ALPHA_FLATTENED',
          'GIF has no partly transparent pixels. They became clear or solid.',
        ),
      ]
    : []
}

export const blankChanges = ({ blank, empty }: SeenRows, filled = false): Change[] =>
  blank
    ? [
        change(
          'BLANK_OUTPUT',
          empty && !filled ? 'Every pixel is transparent.' : 'Every pixel has the same color.',
        ),
      ]
    : []

/** What a limit on the bytes did to the quality and to the size. */
export function limitChanges({
  quality,
  wanted,
  limit,
  size,
  planned,
}: {
  readonly quality?: number
  readonly wanted: number | undefined
  readonly limit: number
  readonly size: Box
  readonly planned: Box
}): Change[] {
  const smaller = size.width !== planned.width || size.height !== planned.height
  if (limit === Infinity || (!smaller && (quality === undefined || quality === wanted))) return []
  const parts = [
    ...(quality === undefined ? [] : [`quality ${quality}`]),
    ...(smaller ? [`${dimensions(size)} pixels instead of ${dimensions(planned)}`] : []),
  ]
  const text = parts.join(' and ').replace(/^q/u, 'Q')
  return [change('QUALITY_CHOSEN', `${text} to stay within ${count(limit)} bytes.`)]
}

/** EXIF, the color profile and XMP are never copied. Say which ones the file had. */
export const framesChange = (frames: number, frame: number) =>
  change('FRAMES_DROPPED', `The file has ${count(frames)} frames. The output holds frame ${frame}.`)

export function metadataChanges(
  { exif, icc, xmp, position, missing }: Held,
  /** Were the colors converted? Adding the old profile again would change them. */
  srgb = false,
): Change[] {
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
    ...(dropped.length
      ? [
          change(
            'METADATA_DROPPED',
            `Left out ${listed(dropped)}.${icc && srgb ? ' The colors are sRGB now and need no profile.' : ''}`,
          ),
        ]
      : []),
    ...(open.length
      ? [
          change(
            'METADATA_NOT_CHECKED',
            `Could not check if the file holds ${listed(open)}${missing ? ` without ${missing}` : ''}. The output has none.`,
          ),
        ]
      : []),
  ]
}

export const turnedChange = (orientation: number) =>
  change('TURNED', `Turned upright. The file stores the picture with orientation ${orientation}.`)
