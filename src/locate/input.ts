import type { AbortOptions } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { withInput } from '../inspect/inspect.ts'
import { checkOptions } from '../inspect/options.ts'
import { previewImage } from '../inspect/preview.ts'
import { type SelectionOptions, selectedDataset, selectPlane } from '../inspect/selection.ts'
import { type PictureInput, splitPicture } from '../picture.ts'
import type { ImageInput } from '../source.ts'
import { normalize } from './features.ts'
import { match, type Picture, result } from './match.ts'
import { verify } from './verify.ts'

export type LocateInput<Input> = PictureInput<Input, SelectionOptions>
export interface LocateOptions<Input> extends AbortOptions {
  /** The picture to search. */
  in: LocateInput<Input>
  /** Choices for the first picture, such as `region`. */
  part?: SelectionOptions
  /** Choices for the picture in `in`. */
  whole?: SelectionOptions
}

type Source = { input: ImageInput; options: SelectionOptions }
async function picture({ input, options }: Source, platform: FormatPlatform): Promise<Picture> {
  return withInput(
    input,
    options,
    async (session) => {
      const result = await previewImage(session, options, platform, { width: 800, height: 800 })
      if (!('selection' in result) || !result.selection)
        throw invalidInput('Choose a single plane for locate.')
      const region =
        options.level === undefined && result.selection.level !== 0
          ? selectPlane(session, await selectedDataset(session, options), options).selection.region
          : result.selection.region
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
    await platform.formats.discover(),
  )
}

export async function locateWith<Input>(
  part: LocateInput<Input>,
  options: LocateOptions<Input>,
  open: (input: Input, options: SelectionOptions) => Promise<Source>,
  platform: FormatPlatform,
) {
  if (!options || options.in === undefined) throw invalidInput('Set "in" to the picture to search.')
  checkKeys(options, ['in', 'part', 'whole', 'signal'], 'locate option')
  const both = options.signal ? { signal: options.signal } : {}
  const first = splitPicture<Input, SelectionOptions>(part, { ...both, ...options.part })
  const second = splitPicture<Input, SelectionOptions>(options.in, { ...both, ...options.whole })
  checkOptions('extract', first.options)
  checkOptions('extract', second.options)
  const p = await picture(await open(first.file, first.options), platform)
  const source = await open(second.file, second.options)
  const w = await picture(source, platform)
  const found = match(p, w)
  // A small placement can be read once at native resolution. A second
  // overview would throw away exactly the pixels needed for refinement.
  if (
    found.answer !== 'yes' ||
    found.kind === 'variant' ||
    found.inverted ||
    found.matrix.g ||
    found.matrix.h ||
    p.width !== p.originalWidth ||
    p.height !== p.originalHeight ||
    (w.width === w.originalWidth && w.height === w.originalHeight) ||
    !w.originalWidth ||
    !w.originalHeight ||
    source.options.region
  )
    return found
  const xs = found.corners.map((v) => v.x),
    ys = found.corners.map((v) => v.y)
  const x = Math.max(0, Math.floor(Math.min(...xs)) - 6),
    y = Math.max(0, Math.floor(Math.min(...ys)) - 6)
  const width = Math.min(w.originalWidth, Math.ceil(Math.max(...xs)) + 6) - x
  const height = Math.min(w.originalHeight, Math.ceil(Math.max(...ys)) + 6) - y
  if (width > 800 || height > 800 || width < 36 || height < 36) return found
  const patch = await picture(
    { input: source.input, options: { ...source.options, region: { x, y, width, height } } },
    platform,
  )
  const m = found.matrix
  const fine = verify(p, patch, { ...m, tx: m.tx - x, ty: m.ty - y })
  if (fine.matched < 6 || fine.same < found.same * 0.9) return found
  fine.m.tx += x
  fine.m.ty += y
  return result(p, { ...w, width: w.originalWidth, height: w.originalHeight }, fine, false)
}
