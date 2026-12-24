import type { AbortOptions } from '../../../abort.ts'
import type { ImageCodec } from '../../../codec.ts'
import { sourceFacts } from '../../../codec.ts'
import { decodeJpeg } from '../../../codecs/jpeg-decoder-entry.ts'
import { isTiff } from '../../../codecs/tiff-signature.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../../../errors.ts'
import { type ImageLimits, validateImageDimensions } from '../../../limits.ts'
import type { ImageSource } from '../../../source.ts'
import { develop, developmentNote } from './develop.ts'
import { type Dng, header, one } from './header.ts'

type Size = { width: number; height: number }
async function preview(
  d: Dng,
  limits: ImageLimits,
  options: AbortOptions,
  covers: (p: Size) => boolean,
) {
  const { crop, pictures } = d.info
  for (const p of pictures
    .filter(
      (p) =>
        p.role === 'preview' &&
        p.compression === 7 &&
        covers(p) &&
        Math.abs(((p.width / p.height) * crop.height) / crop.width - 1) < 0.01,
    )
    .sort((a, b) => b.width * b.height - a.width * a.height)) {
    const dir = d.t.getDirectory(p.index)
    if (
      !dir ||
      dir.tiled ||
      dir.getTagInfo?.(273)?.count !== 1 ||
      dir.getTagInfo?.(279)?.count !== 1
    )
      continue
    try {
      const offset = await one(dir, 273, 0),
        size = await one(dir, 279, 0)
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(size) ||
        offset < 8 ||
        size < 4 ||
        offset + size > d.source.size
      )
        continue
      const source: ImageSource = {
        size,
        read(i, n, o) {
          if (i < 0 || i > size || n < 0) throw invalidInput('Invalid DNG preview range.')
          return d.source.read(offset + i, Math.min(n, size - i), o)
        },
      }
      // A preview can end with a second JPEG (for example an HDR gain map).
      const tail = await source.read(size - Math.min(32, size), Math.min(32, size), options)
      let i = tail.length - 1
      while (i > 1 && tail[i] === 0) i--
      if (tail[i] !== 217 || tail[i - 1] !== 255) continue
      const { jpegRasterInput } = await import('../../../codecs/jpeg-input.ts')
      const meta = await jpegRasterInput.metadata(source, limits, options)
      if (
        meta.width === p.width &&
        meta.height === p.height &&
        (meta.colorSpace === 'ycbcr' || meta.colorSpace === 'rgb' || meta.colorSpace === 'gray')
      )
        return { meta, open: () => decodeJpeg(source, limits, options) }
    } catch (error) {
      if (!(error instanceof ImageError) || options.signal?.aborted) throw error
    }
  }
}

export function dngDisplay(
  mode: 'auto' | 'raw' | 'preview',
  covers?: (p: Size) => boolean,
): ImageCodec {
  async function picture(source: ImageSource, limits: ImageLimits, options: AbortOptions = {}) {
    const d = await header(source, options)
    const full = (p: Size) => p.width === d.info.crop.width && p.height === d.info.crop.height
    const jpeg =
      mode === 'raw'
        ? undefined
        : await preview(d, limits, options, covers ?? (mode === 'preview' ? () => true : full))
    if (mode === 'preview' && !jpeg)
      throw unsupportedOperation('DNG has no usable JPEG preview. Choose the raw image.')
    const { width, height } = jpeg?.meta ?? d.info.crop
    validateImageDimensions(width, height, 1, limits)
    const guide =
      mode === 'auto' && !jpeg
        ? await preview(
            d,
            limits,
            options,
            (p) =>
              p.width >= 32 &&
              p.height >= 32 &&
              p.width < width &&
              p.height < height &&
              p.width * p.height <= 2097152,
          )
        : undefined
    const variant = jpeg
      ? `Used the ${width} x ${height} embedded JPEG preview in the DNG.`
      : (await developmentNote(d)) +
        (guide
          ? ' A smaller preview guides brightness if the light and dark areas agree. A different picture can pass this check. Choose dng-raw for baseline exposure alone.'
          : '')
    const metadata = {
      format: 'dng',
      mimeType: 'image/x-adobe-dng',
      width,
      height,
      orientation: d.info.orientation,
      bitDepth: 8,
      channels: 3,
      hasAlpha: false,
      colorSpace: 'srgb',
      variant: jpeg ? 'preview' : 'raw',
      displayNote: variant,
      displayId: jpeg ? 'dng-preview' : 'dng-raw',
      displayChange: { code: jpeg ? 'LEVEL_USED' : 'VALUES_TO_COLORS', message: variant },
    }
    return { d, jpeg, guide, metadata }
  }
  return {
    format: 'dng',
    [sourceFacts]: { cameraMetadata: true, display: 'camera' },
    mimeTypes: ['image/x-adobe-dng'],
    minimumBytes: 8,
    detect: isTiff,
    async metadata(source, limits, options) {
      return (await picture(source, limits, options)).metadata
    },
    async createDecoder(source, limits, options) {
      const { d, jpeg, guide, metadata } = await picture(source, limits, options)
      if (jpeg) return jpeg.open()
      const { width, height } = metadata
      return {
        width,
        height,
        pixelFormat: 'rgb8',
        capabilities: {
          sequential: true,
          regionDecode: false,
          scaledDecode: false,
          progressive: false,
        },
        async *decode(request = {}) {
          if (request.counter) request.counter.starts++
          yield* develop(d, request.signal ? { signal: request.signal } : {}, guide?.open)
        },
      }
    },
  }
}
