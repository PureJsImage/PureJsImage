import { throwIfAborted } from '../abort.ts'
import { type ImageCodec, type ImageMetadata, withFacts } from '../codec.ts'
import { ImageError, unsupportedOperation } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import { exifOrientation, normalizeExifOrientation } from '../metadata.ts'
import type { ImageSource } from '../source.ts'
import {
  colorChannels,
  isPsd,
  type PsdFile,
  psdHeaderBytes,
  readPsdFile,
  readResource,
  resource,
  uint16,
  uint32,
  unicodeString,
} from './psd-file.ts'
import { type PsdLayerStart, readLayerStart } from './psd-layers.ts'

const maximumMetadata = 16 * 1024 * 1024

/** A PSD whose sections are known. */
export interface PsdOpened {
  readonly file: PsdFile
  readonly start: PsdLayerStart
  /** False when the file says that its merged picture is blank. */
  readonly merged: boolean
  /** Photoshop or Illustrator wrote the file. */
  readonly adobe: boolean
  readonly metadata: ImageMetadata
}

const colorSpaces: Readonly<Record<PsdFile['mode'], string>> = {
  bitmap: 'gray',
  gray: 'gray',
  indexed: 'indexed',
  rgb: 'srgb',
  cmyk: 'cmyk',
  multichannel: 'multichannel',
  duotone: 'gray',
  lab: 'cie-lab',
}

/** Whether the first channel after the colors is the transparency of the merged picture. */
export const hasMergedAlpha = (
  { mode, channels }: PsdFile,
  { transparent }: PsdLayerStart,
): boolean =>
  transparent && mode !== 'bitmap' && mode !== 'multichannel' && channels > colorChannels[mode]

/** Read what the sections say. No layer record and no pixel is read. */
export async function openPsd(
  source: ImageSource,
  limits: ImageLimits,
  options: { readonly signal?: AbortSignal } = {},
): Promise<PsdOpened> {
  const file = await readPsdFile(source, limits, options)
  const start = await readLayerStart(source, file)
  throwIfAborted(options.signal)
  const { width, height, depth, mode, big, resources } = file
  const version = await readResource(source, file, resource.version, 65_536)
  const density = await readResource(source, file, resource.resolution, 64)
  // The resolution is stored in pixels per inch, whatever unit the program shows.
  const x = density && density.length >= 12 ? uint32(density, 0) / 65_536 : 0
  const y = density && density.length >= 12 ? uint32(density, 8) / 65_536 : 0
  const clear =
    mode === 'indexed' && (await readResource(source, file, resource.transparentIndex, 64))
  const alpha = hasMergedAlpha(file, start) || (!!clear && uint16(clear, 0) < 256)
  const colors = colorSpaces[mode] === 'gray' ? 1 : 3
  return {
    file,
    start,
    adobe: !!version && version.length > 9 && /^Adobe/.test(unicodeString(version.subarray(5))),
    merged: !(version && version.length >= 5 && version[4] === 0) && file.picture + 2 < source.size,
    metadata: {
      width,
      height,
      format: 'psd',
      mimeType: 'image/vnd.adobe.photoshop',
      hasAlpha: alpha,
      colorSpace: colorSpaces[mode],
      bitDepth: depth,
      sampleFormat: depth === 32 ? 'floating-point' : 'unsigned-integer',
      frames: 1,
      components: colorChannels[mode] || file.channels,
      channels: alpha ? 4 : colors,
      lossless: true,
      variant: big ? 'PSB' : 'PSD',
      ...(x > 0 && y > 0 ? { pixelDensity: { x, y, unit: 'inch' as const } } : {}),
      ...(resources.has(resource.icc) ? { colorProfile: { kind: 'icc' as const } } : {}),
    },
  }
}

export const maximize =
  'For the whole picture, save the file in Photoshop again with "Maximize Compatibility" switched on.'

/** Why the merged picture cannot be used. */
export function mergedIssue({ file, merged, start }: PsdOpened): string | undefined {
  if (file.mode === 'multichannel')
    return `This PSD has ${file.channels} separate channels and no colors for them, so it has no picture of all.`
  if (merged) return undefined
  return `This PSD has no merged picture. It was saved without "Maximize Compatibility", so the stored one is blank.${start.count ? '' : ' It has no layers either.'}`
}

export const psdCodec: ImageCodec = /* @__PURE__ */ withFacts(
  {
    streamsRows: true,
    grayIsPicture: true,
    async picture(source, limits, options) {
      const opened = await openPsd(source, limits, options)
      const { listPictures } = await import('./psd-pictures.ts')
      try {
        return await listPictures(source, opened, limits, options)
      } catch (error) {
        throwIfAborted(options.signal)
        if (!(error instanceof ImageError)) throw error
        // The merged picture does not need the layers.
        const issue = mergedIssue(opened)
        const note = `The layers cannot be listed. ${error.message}.`
        return {
          ...opened.metadata,
          ...(issue ? { unsupportedPreview: `${issue} ${note}` } : { note }),
        }
      }
    },
  },
  {
    format: 'psd',
    mimeTypes: ['image/vnd.adobe.photoshop', 'image/x-photoshop', 'application/x-photoshop'],
    minimumBytes: psdHeaderBytes,
    detect: isPsd,
    metadata: async (source, limits, options) => (await openPsd(source, limits, options)).metadata,
    async preservedMetadata(source, limits, options) {
      const file = await readPsdFile(source, limits, options)
      const read = (wanted: boolean, id: number) =>
        wanted ? readResource(source, file, id, maximumMetadata) : undefined
      const exif = await read(options?.exif !== false, resource.exif)
      // CMYK and Lab become sRGB, so their profile does not describe the output.
      const keepsColor = file.mode === 'rgb' || file.mode === 'gray' || file.mode === 'indexed'
      const icc = await read(options?.icc !== false && keepsColor, resource.icc)
      const xmp = await read(options?.xmp !== false, resource.xmp)
      // The pixels are stored upright, whatever the EXIF of the photo said.
      const turned = exif && (exifOrientation(exif) ?? 1) !== 1
      return {
        ...(exif ? { exif: turned ? normalizeExifOrientation(exif) : exif } : {}),
        ...(icc ? { icc } : {}),
        ...(xmp ? { xmp } : {}),
      }
    },
    async createDecoder(source, limits, options = {}) {
      const opened = await openPsd(source, limits, options)
      const issue = mergedIssue(opened)
      if (issue)
        throw unsupportedOperation(
          opened.file.mode === 'multichannel' ? issue : `${issue} ${maximize}`,
        )
      const { createMergedDecoder } = await import('./psd-pictures.ts')
      return createMergedDecoder(source, opened, options)
    },
  },
)
