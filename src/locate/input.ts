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
import { isolated } from './isolated.ts'
import { type Location, match, result } from './match.ts'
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
}

type Source = { input: ImageInput; options: SelectionOptions }
async function picture({ input, options }: Source, platform: FormatPlatform, black = false) {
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
      const onBlack = black && channels === 4 ? new Float32Array(values.length) : undefined
      for (let i = 0, j = 0; i < values.length; i++, j += channels) {
        const v =
          channels === 1
            ? Number(data[j])
            : (77 * Number(data[j]) + 150 * Number(data[j + 1]) + 29 * Number(data[j + 2])) / 256
        values[i] = channels === 4 ? opaque + ((v - opaque) * Number(data[j + 3])) / opaque : v
        if (onBlack) onBlack[i] = (v * Number(data[j + 3])) / opaque
      }
      return {
        width,
        onBlack,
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
  const source = await open(second.file, second.options)
  const w = await picture(source, platform)
  // Sample the page before putting a background behind transparent pixels.
  let dark = 0,
    light = 0
  // Use a prime sample count to avoid selecting the same column in every row.
  for (let i = 0; i < 509; i++) {
    const value = Number(w.data[Math.floor((i * w.data.length) / 509)])
    if (value < 12) dark++
    if (value > 243) light++
  }
  const black = dark > 254
  const area = w.originalWidth * w.originalHeight
  const p = await picture(await open(first.file, first.options), platform, black)
  const paper = black || light > 254
  // On busy pages a small object can lose its corners to stronger ones elsewhere.
  const smallPart = p.originalWidth * p.originalHeight * (paper ? 2 : 9) < area
  function retry(): ReturnType<typeof match> {
    // Preserve the original corner search. Use black only for the second look.
    if (p.onBlack) p.data = normalize(p.onBlack)
    const fit = paper ? isolated(p, w, black ? 0 : 255) : undefined
    return (
      fit ?? {
        answer: 'unclear',
        reason: 'Small copies lose detail. Crop around one object and retry.',
      }
    )
  }
  const found = match(p, w, smallPart ? retry : undefined)
  if (found.answer !== 'yes') return found
  const { matrix } = found
  const sx = p.width / p.originalWidth,
    sy = p.height / p.originalHeight
  const input = found.inverted ? negativeOf(p) : p
  const seen = shift(
    input,
    w,
    rescale(matrix, sx, sy, w.width / w.originalWidth, w.height / w.originalHeight),
  )
  // How much larger the area of the whole gets when only that area is read.
  const side = Math.max(p.width, p.height),
    placed = (found.scale * side) / sx
  const gain = Math.min(side, placed) / Math.min(side, (placed * w.width) / w.originalWidth)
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
