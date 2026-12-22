import { invalidInput } from '../errors.ts'
import { discover } from '../inspect/discover.ts'
import { withInput } from '../inspect/inspect.ts'
import { type PreviewPlatform, previewImage } from '../inspect/preview.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { ImageInput } from '../source.ts'
import { match, type Picture } from './match.ts'

export interface LocateOptions<Input> {
  in: Input
  part?: SelectionOptions
  whole?: SelectionOptions
}

export function normalize(samples: Float32Array | Uint16Array) {
  let low = Infinity,
    high = -Infinity
  for (let i = 0; i < samples.length; i++) {
    const v = Number(samples[i])
    if (Number.isFinite(v)) {
      low = Math.min(low, v)
      high = Math.max(high, v)
    }
  }
  const data = new Uint8Array(samples.length)
  if (high > low)
    for (let i = 0; i < data.length; i++)
      data[i] = Math.round(((Number(samples[i]) - low) * 255) / (high - low))
  return data
}

type Source = { input: ImageInput; options: SelectionOptions }
async function picture({ input, options }: Source, platform: PreviewPlatform): Promise<Picture> {
  return withInput(
    input,
    options,
    async (session) => {
      const result = await previewImage(session, options, platform, { width: 800, height: 800 })
      if (!('selection' in result) || !result.selection)
        throw invalidInput('Choose a single plane for locate.')
      const region = result.selection.fullResolutionRegion ?? result.selection.region
      const raw = await result.image.toRaw(options.signal ? { signal: options.signal } : {})
      const { width, height, data } = raw
      const values = new Float32Array(width * height)
      const channels = data.length / values.length
      const opaque = data instanceof Uint16Array ? 65535 : data instanceof Float32Array ? 1 : 255
      for (let i = 0, j = 0; i < values.length; i++, j += channels) {
        const v =
          channels === 1
            ? Number(data[j])
            : (77 * Number(data[j]) + 150 * Number(data[j + 1]) + 29 * Number(data[j + 2])) / 256
        values[i] = channels === 4 ? opaque + ((v - opaque) * Number(data[j + 3])) / opaque : v
      }
      return {
        width,
        height,
        data: normalize(values),
        originalWidth: region.width,
        originalHeight: region.height,
      }
    },
    discover,
  )
}

export async function locateWith<Input>(
  part: Input,
  options: LocateOptions<Input>,
  open: (input: Input, options: SelectionOptions) => Promise<Source>,
  platform: PreviewPlatform,
) {
  if (!options || options.in === undefined) throw invalidInput('Set "in" to the picture to search.')
  const p = await picture(await open(part, options.part ?? {}), platform)
  const w = await picture(await open(options.in, options.whole ?? {}), platform)
  return match(p, w)
}
