import type { AbortOptions } from '../../../abort.ts'
import type { DecodeRequest, ImageCodec } from '../../../codec.ts'
import { withFacts } from '../../../codec.ts'
import { linearToSrgb } from '../../../codecs/icc.ts'
import { invalidInput, unsupportedOperation } from '../../../errors.ts'
import { type ImageLimits, validateImageDimensions } from '../../../limits.ts'
import type { ImageSource } from '../../../source.ts'
import { stripes } from './blocks.ts'
import { isExr, readHeaders } from './header.ts'

async function picture(source: ImageSource, limits: ImageLimits, options: AbortOptions = {}) {
  const [p, other] = await readHeaders(source, options)
  if (!p || other)
    throw unsupportedOperation('For multipart OpenEXR choose a dataset and a display range.')
  const level = p.levels[0]
  if (!level) throw invalidInput('Missing OpenEXR level')
  const { width, height } = level
  validateImageDimensions(width, height, 1, limits)
  const named = (name: string) => p.channels.find((c) => c.name === name)
  const r = named('R'),
    g = named('G'),
    b = named('B'),
    a = named('A')
  const gray = named('Y') ?? (p.channels.length === 1 ? p.channels[0] : undefined)
  const channels = r && g && b ? [r, g, b] : gray ? [gray] : []
  const rgb = channels.length === 3
  if (a && a !== gray) channels.push(a)
  const alpha = channels.length === (rgb ? 4 : 2)
  if (
    !channels.length ||
    (!rgb && !gray) ||
    channels.some((c) => c.type === 'UINT' || c.sx !== 1 || c.sy !== 1)
  )
    throw unsupportedOperation(
      'For these OpenEXR channels choose a channel index and a display range.',
    )
  const variant = rgb ? 'RGB' : gray?.name === 'Y' ? 'Y' : 'one channel'
  const metadata = {
    width,
    height,
    format: 'exr',
    mimeType: 'image/x-exr',
    hasAlpha: alpha,
    channels: alpha ? 4 : 3,
    bitDepth: Math.max(...channels.map((c) => 8 * c.bytes)),
    sampleFormat: 'floating-point' as const,
    colorSpace: 'linear-rgb',
    variant,
    displayNote: 'OpenEXR picture at 0 EV. Choose a channel for the original values.',
    displayChange: {
      code: 'VALUES_CLIPPED',
      message: `OpenEXR uses ${variant} from the data window at 0 EV. Linear values above white (1) are clipped, negatives and NaNs become black. The preview assumes sRGB primaries and leaves out other channels except alpha.`,
    },
  }
  return { p, level, channels, rgb, alpha, metadata }
}

function srgb(value: number) {
  return value >= 1 ? 255 : value > 0 ? Math.round(255 * linearToSrgb(value)) : 0
}

/** Display adapter for convert. The scientific reader always returns the stored values. */
export const exrDisplay: ImageCodec = /* @__PURE__ */ withFacts(
  { display: 'channels' },
  {
    format: 'exr',
    mimeTypes: ['image/x-exr'],
    minimumBytes: 4,
    detect: isExr,
    async metadata(source, limits, options) {
      return (await picture(source, limits, options)).metadata
    },
    async createDecoder(source, limits, options) {
      const { p, level, channels, rgb, alpha } = await picture(source, limits, options)
      const pixelFormat = alpha ? 'rgba8' : 'rgb8'
      const bytes = alpha ? 4 : 3
      return {
        width: level.width,
        height: level.height,
        pixelFormat,
        capabilities: {
          sequential: true,
          regionDecode: true,
          scaledDecode: false,
          progressive: false,
        },
        async *decode(request: DecodeRequest = {}) {
          const { x = 0, y = 0, width = level.width - x, height = level.height - y } = request
          if (
            ![x, y, width, height].every(Number.isSafeInteger) ||
            x < 0 ||
            y < 0 ||
            width < 1 ||
            height < 1 ||
            x + width > level.width ||
            y + height > level.height ||
            request.scaleDenominator !== undefined
          )
            throw invalidInput('Invalid OpenEXR display region')
          if (request.counter) request.counter.starts++
          for await (const row of stripes(
            source,
            p,
            level,
            channels,
            { ...request, x, y, width, height },
            request.counter,
          )) {
            const view = new DataView(row.data.buffer, row.data.byteOffset, row.data.byteLength)
            const data = new Uint8Array(width * row.height * bytes)
            const step = channels.length * 4
            for (let i = 0, j = 0; i < view.byteLength; i += step, j += bytes) {
              const opacity = alpha ? view.getFloat32(i + step - 4) : 1
              const scale = opacity > 0 ? 1 / opacity : 0
              const red = srgb(view.getFloat32(i) * scale)
              data[j] = red
              data[j + 1] = rgb ? srgb(view.getFloat32(i + 4) * scale) : red
              data[j + 2] = rgb ? srgb(view.getFloat32(i + 8) * scale) : red
              if (alpha) data[j + 3] = Math.round(Math.min(1, Math.max(0, opacity)) * 255)
            }
            yield {
              x: 0,
              y: row.y - y,
              width,
              height: row.height,
              stride: width * bytes,
              format: pixelFormat,
              data,
            }
          }
        },
      }
    },
  },
)
