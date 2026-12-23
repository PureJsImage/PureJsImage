import type { EngineValue, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { type Context, colors, ownValue, type Step } from '../step.ts'

export type PageSamples = Uint8Array | Uint16Array
export function samples({ data }: Tile) {
  if (data instanceof Uint8Array || data instanceof Uint16Array) return data
  throw invalidInput('Use an 8 or 16 bit scan.')
}

export function paper(step: Step) {
  const { image, components } = step
  const full = image.kind === 'mask' ? 1 : image.type === 'uint16' ? 65535 : 255
  if (
    !['uint8', 'uint16'].includes(image.type) ||
    colors(step).length !== (image.kind === 'color' ? 3 : 1) ||
    components.some((c) => c.missing.length || c.whiteIsZero || c.conversion) ||
    step.ranges?.some(([lo, hi]) => lo !== 0 || hi !== full)
  )
    throw invalidInput(
      'Use a full range 8 or 16 bit gray or color scan with dark ink and no missing samples.',
    )
  return full
}

export function brightness(data: PageSamples, i: number, channels: number) {
  return channels < 3
    ? (data[i] ?? 0)
    : ((data[i] ?? 0) * 54 + (data[i + 1] ?? 0) * 183 + (data[i + 2] ?? 0) * 19) / 256
}

export class Page {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
  readonly scale: number
  constructor(width: number, height: number, scale: number) {
    this.width = width
    this.height = height
    this.scale = scale
    this.data = new Uint8Array(width * height)
  }
}

// Average square cells. The last row and column may contain fewer samples.
export function page(context: Context, step: Step): EngineValue<Page> {
  const { image } = step
  const full = paper(step)
  const scale = Math.ceil(Math.max(image.width, image.height) / 1024)
  const width = Math.ceil(image.width / scale),
    height = Math.ceil(image.height / scale)
  return ownValue(context, {
    key: `${image.key}/paper`,
    image,
    needs: [],
    block: 256,
    bytes: width * height * 9,
    begin() {
      const sum = new Float64Array(width * height)
      return {
        add(tile) {
          const data = samples(tile)
          const { channels, stride } = tile
          for (let y = 0; y < tile.height; y++) {
            const row = Math.floor((tile.y + y) / scale) * width
            for (let x = 0, i = y * stride; x < tile.width; x++, i += channels) {
              const k = row + Math.floor((tile.x + x) / scale)
              sum[k] = (sum[k] ?? 0) + brightness(data, i, channels)
            }
          }
        },
        finish() {
          const p = new Page(width, height, scale)
          for (let y = 0, k = 0; y < height; y++) {
            const rows = Math.min(scale, image.height - y * scale)
            for (let x = 0; x < width; x++, k++) {
              const area = rows * Math.min(scale, image.width - x * scale)
              const mean = (sum[k] ?? 0) / area
              p.data[k] = Math.round(255 * (full === 1 ? 1 - mean : mean / full))
            }
          }
          return p
        },
      }
    },
  })
}
