import { invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { SessionInput } from '../inspect/inspect.ts'
import { withInput } from '../inspect/inspect.ts'
import { previewImage } from '../inspect/preview.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { ImageInput } from '../source.ts'
import type { Area, Patch, Size } from './types.ts'

/** A picture that was opened before, and the choices for it. */
export interface Source {
  readonly input: ImageInput | SessionInput
  readonly options: SelectionOptions
}

type Drawn = Extract<Awaited<ReturnType<typeof previewImage>>, { readonly image: unknown }>

/** The pixels as three bytes each. Transparent ones show white, as in a JPEG. */
async function colorsOf({ image }: Drawn, signal: AbortSignal | undefined) {
  const { width, height, data } = await image.toRaw(signal ? { signal } : {})
  if (image.damage) throw invalidInput(image.damage.message)
  const pixels = width * height
  const channels = data.length / pixels
  const scale = data instanceof Uint16Array ? 1 / 257 : data instanceof Float32Array ? 255 : 1
  const output = new Uint8Array(pixels * 3)
  const alpha = channels === 4 || channels === 2 ? channels - 1 : 0
  for (let i = 0, from = 0, to = 0; i < pixels; i++, from += channels) {
    const cover = alpha ? (Number(data[from + alpha]) * scale) / 255 : 1
    for (let c = 0; c < 3; c++, to++) {
      const value = Number(data[from + (channels < 3 ? 0 : c)]) * scale
      output[to] = Math.max(0, Math.min(255, Math.round(value * cover + 255 * (1 - cover))))
    }
  }
  return { data: output, width, height }
}

/**
 * Read a part of a picture, with `step` of its pixels in one. `size` is the picture as `locate`
 * counts it, which is the region when the options have one.
 */
export async function readPatch(
  { input, options }: Source,
  size: Size,
  { area, step }: { readonly area: Area; readonly step: number },
  platform: FormatPlatform,
): Promise<Patch> {
  const { region, level, signal } = options
  const whole = { x: 0, y: 0, ...size }
  return withInput(
    input,
    options,
    async (session) => {
      const read = (part: Area, all: boolean) =>
        previewImage(
          session,
          all
            ? options
            : {
                ...options,
                region: {
                  x: (region?.x ?? 0) + part.x,
                  y: (region?.y ?? 0) + part.y,
                  width: part.width,
                  height: part.height,
                },
              },
          platform,
          {
            width: Math.max(1, Math.ceil(part.width / step)),
            height: Math.max(1, Math.ceil(part.height / step)),
          },
        )
      // Positions in a stored level, and in a map that is shown upside down, count otherwise.
      let part: Area = level === undefined ? area : whole
      let drawn = await read(part, part === whole)
      if (part !== whole && 'display' in drawn && drawn.display && 'flipY' in drawn.display) {
        part = whole
        drawn = await read(whole, true)
      }
      const patch = await colorsOf(drawn, signal)
      const { x, y, width, height } = part
      return { ...patch, x, y, stepX: width / patch.width, stepY: height / patch.height }
    },
    await platform.formats.discover(),
  )
}
