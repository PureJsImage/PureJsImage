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
import { negativeOf, normalize } from './features.ts'
import { type Location, match, type Picture, type Result, result } from './match.ts'
import { judge, type Shift, shift, unsettled } from './shift.ts'
import { rescale, verify } from './verify.ts'

export type LocateInput<Input> = PictureInput<Input, SelectionOptions>
export interface LocateOptions<Input> extends AbortOptions {
  /** The picture to search. */
  in: LocateInput<Input>
  /** Choices for the first picture, such as `region`. */
  part?: SelectionOptions
  /** Choices for the picture in `in`. */
  whole?: SelectionOptions
  /**
   * Also draw a PNG with the part, its place in the whole, turned and scaled to match, and the
   * difference.
   */
  sheet?: boolean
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
  checkKeys(options, ['in', 'part', 'whole', 'sheet', 'signal'], 'locate option')
  if (options.sheet !== undefined && typeof options.sheet !== 'boolean')
    throw invalidInput('Set "sheet" to true or false.')
  const both = options.signal ? { signal: options.signal } : {}
  const first = splitPicture<Input, SelectionOptions>(part, { ...both, ...options.part })
  const second = splitPicture<Input, SelectionOptions>(options.in, { ...both, ...options.whole })
  checkOptions('extract', first.options)
  checkOptions('extract', second.options)
  const own = await open(first.file, first.options)
  const p = await picture(own, platform)
  const source = await open(second.file, second.options)
  const w = await picture(source, platform)
  if (!options.sheet) return placeOf(p, w, source, platform)
  const tried: { place: Location; quality: number }[] = []
  const found = await placeOf(p, w, source, platform, (place, quality) =>
    tried.push({ place, quality }),
  )
  const best = tried.sort((a, b) => b.quality - a.quality).slice(0, 2)
  const { locateSheet } = await import('./sheet.ts')
  const sheet = await locateSheet(
    own,
    source,
    [p, w],
    found,
    found.answer === 'unclear' ? best.map(({ place }) => place) : [],
    platform,
  )
  return { ...found, sheet }
}

/** Find the place, and measure it again with more pixels if that can help. */
async function placeOf(
  p: Picture,
  w: Picture,
  source: Source,
  platform: FormatPlatform,
  tried?: Parameters<typeof match>[2],
): Promise<Result> {
  const found = match(p, w, tried)
  if (found.answer !== 'yes') return found
  const { matrix } = found
  const sx = p.width / Number(p.originalWidth),
    sy = p.height / Number(p.originalHeight)
  const input = found.inverted ? negativeOf(p) : p
  const seen = shift(
    input,
    w,
    rescale(matrix, sx, sy, w.width / Number(w.originalWidth), w.height / Number(w.originalHeight)),
  )
  // How much larger the area of the whole gets when only that area is read.
  const side = Math.max(p.width, p.height),
    placed = (found.scale * side) / sx
  const gain = Math.min(side, placed) / Math.min(side, (placed * w.width) / Number(w.originalWidth))
  const closer = found.kind === 'copy' && unsettled(seen, gain)
  // A small placement can be read once at native resolution. A second
  // overview would throw away exactly the pixels needed for refinement.
  const small = !(found.inverted || matrix.g || matrix.h || sx < 1 || sy < 1)
  if (
    found.kind === 'variant' ||
    !(small || closer) ||
    (w.width === w.originalWidth && w.height === w.originalHeight) ||
    !w.originalWidth ||
    !w.originalHeight ||
    source.options.region
  )
    return describe(found, seen)
  const xs = found.corners.map((v) => v.x),
    ys = found.corners.map((v) => v.y)
  const x = Math.max(0, Math.floor(Math.min(...xs)) - 6),
    y = Math.max(0, Math.floor(Math.min(...ys)) - 6)
  const width = Math.min(w.originalWidth, Math.ceil(Math.max(...xs)) + 6) - x
  const height = Math.min(w.originalHeight, Math.ceil(Math.max(...ys)) + 6) - y
  const native = small && width <= 800 && height <= 800
  if (Math.min(width, height) < 36 || !(native || closer)) return describe(found, seen)
  const patch = await picture(
    { input: source.input, options: { ...source.options, region: { x, y, width, height } } },
    platform,
  )
  const at = {
    ...matrix,
    a: matrix.a - x * (matrix.g ?? 0),
    b: matrix.b - x * (matrix.h ?? 0),
    c: matrix.c - y * (matrix.g ?? 0),
    d: matrix.d - y * (matrix.h ?? 0),
    tx: matrix.tx - x,
    ty: matrix.ty - y,
  }
  const fine = verify(input, patch, rescale(at, sx, sy, patch.width / width, patch.height / height))
  if (fine.matched < 6 || fine.same < found.same * 0.9) return describe(found, seen)
  const again = shift(input, patch, fine.m)
  if (!native) return describe(found, again)
  fine.m.tx += x
  fine.m.ty += y
  return describe(
    result(p, { ...w, width: w.originalWidth, height: w.originalHeight }, fine, false),
    again,
  )
}

/** Adds what the moves of small blocks say: a copy, or another photo of the same subject. */
function describe(found: Location, seen: Shift): Location {
  const view = judge(seen, found.same, found.kind !== 'shared')
  if (view === 'apart')
    return {
      ...found,
      kind: 'variant',
      reason:
        'The same subject fits at one position, but its parts are moved by different amounts. This is probably another photo, not a copy.',
    }
  if (found.kind !== 'copy' || view === 'copy') return found
  return {
    ...found,
    reason:
      view === 'little'
        ? `${found.reason} There is too little detail to tell a copy from another photo of the same subject.`
        : `${found.reason} Some parts are moved a little. This can be a copy or another photo of the same subject.`,
  }
}
