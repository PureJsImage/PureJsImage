import { type AbortOptions, combineAbortSignals } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { pageInput } from '../inspect/drawn-page.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { withInput } from '../inspect/inspect.ts'
import { checkOptions } from '../inspect/options.ts'
import { previewImage } from '../inspect/preview.ts'
import { type SelectionOptions, selectedDataset, selectPlane } from '../inspect/selection.ts'
import { type DrawnPage, isDrawnPage, type PictureInput, splitPicture } from '../picture.ts'
import { readPixels } from '../pipeline.ts'
import type { Source } from '../sheet/read.ts'
import { confirm } from './elsewhere.ts'
import { negativeOf, normalize } from './features.ts'
import { around, moved } from './fit.ts'
import { isolated } from './isolated.ts'
import { closerView, limited, search } from './large.ts'
import {
  ambiguous,
  type Location,
  match,
  type Picture,
  type Result,
  repeating,
  result,
} from './match.ts'
import { judge, type Shift, shift, unsettled } from './shift.ts'
import { rescale } from './verify.ts'

export type LocateInput<Input> = PictureInput<DrawnPage | Input, SelectionOptions>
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

async function picture({ input, options }: Source, platform: FormatPlatform, natural = false) {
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
      const { signal } = options
      const read = await result.image[readPixels]({ compare: true, ...(signal && { signal }) })
      if (result.image.damage) throw invalidInput(result.image.damage.message)
      if (!read.result) throw invalidInput('Expected pixels for locate')
      const { width, height, data } = read.result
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
        note:
          session.inspection.reader?.id === 'purejsimage/pdf-pages'
            ? session.inspection.message
            : undefined,
        width,
        // Recover the gray before contrast normalization. On a retry,
        // replace white behind transparent pixels with the paper gray.
        gray(i: number, paper = 255) {
          return Math.round(
            (Number(values[i]) * 255) / opaque +
              (channels === 4 ? (paper - 255) * (1 - Number(data[i * 4 + 3]) / opaque) : 0),
          )
        },
        height,
        data: natural && opaque === 255 ? new Uint8Array(values) : normalize(values),
        originalWidth: region.width,
        originalHeight: region.height,
        ...(result.display && { display: result.display }),
      }
    },
    await platform.formats.discover(),
  )
}

type View = Awaited<ReturnType<typeof picture>>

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
  function selection(choice?: SelectionOptions) {
    const signal = combineAbortSignals(options.signal, choice?.signal)
    return { ...choice, ...(signal && { signal }) }
  }
  const first = splitPicture<DrawnPage | Input, SelectionOptions>(part, selection(options.part))
  const second = splitPicture<DrawnPage | Input, SelectionOptions>(
    options.in,
    selection(options.whole),
  )
  checkOptions('extract', first.options)
  checkOptions('extract', second.options)
  const resolve = (input: Input | DrawnPage, options: SelectionOptions) =>
    isDrawnPage(input) ? { input: pageInput(input), options } : open(input, options)
  const own = await resolve(first.file, first.options)
  const p = await picture(own, platform)
  const source = await resolve(second.file, second.options)
  const w = await picture(source, platform)
  const notes = [p.note, w.note].flatMap((note) => (note ? [note] : []))
  const report = (result: Result) => (notes.length ? { ...result, notes } : result)
  if (!options.sheet) return report(await placeOf(p, w, source, platform))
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
  return report({ ...found, sheet })
}

/** Find the place, and measure it again with more pixels if that can help. */
async function placeOf(
  p: View,
  w: View,
  source: Source,
  platform: FormatPlatform,
  tried?: Parameters<typeof match>[2],
): Promise<Result> {
  let raw = false
  function crop(x: number, y: number, width: number, height: number) {
    return picture(
      { input: source.input, options: { ...source.options, region: { x, y, width, height } } },
      platform,
      raw,
    )
  }
  const { originalWidth: pageWidth, originalHeight: pageHeight } = w
  const sx = p.width / p.originalWidth,
    sy = p.height / p.originalHeight
  let whole: Picture = w
  let found = match(p, w, tried)
  // Only a sure place is a better answer than that several places fit.
  const several =
    found.answer === 'unclear' && (found.tied || found === repeating) ? found : undefined
  const ratio = (pageWidth * pageHeight) / (p.originalWidth * p.originalHeight)
  if (!several?.tied && (found.answer !== 'yes' || found.same < 0.3) && ratio > 2) {
    // Accept scan noise and a slow gradient around the median gray.
    const samples = Uint8Array.from({ length: 509 }, (_, i) =>
      w.gray(Math.floor((i * w.data.length) / 509)),
    ).sort()
    const paper = Number(samples[254])
    if (samples.filter((v) => Math.abs(v - paper) < 11).length > 254) {
      raw = true
      for (const image of [p, w]) {
        const background = image === p ? paper : 255
        for (let i = 0; i < image.data.length; i++) image.data[i] = image.gray(i, background)
      }
      found = await isolated(p, w, paper, source.options.region ? undefined : crop)
    }
  }
  if (found.answer !== 'yes') {
    const view = await closerView(w, source, platform)
    const again = view && (await search(p, view, source.options.signal))
    if (view) whole = view
    // On plain paper, the search for objects knows better why it found nothing.
    if (!raw || again?.answer === 'yes' || again === ambiguous)
      found = again ?? limited(p, whole, found)
  }
  if (found.answer !== 'yes') {
    const { answer, reason } = several ?? found
    return { answer, reason }
  }
  const { matrix } = found
  const input = found.inverted ? negativeOf(p) : p
  const seen = shift(
    input,
    whole,
    rescale(matrix, sx, sy, whole.width / pageWidth, whole.height / pageHeight),
  )
  // How much larger the area of the whole gets when only that area is read.
  const side = Math.max(p.width, p.height),
    placed = (found.scale * side) / sx
  const gain = Math.min(side, placed) / Math.min(side, (placed * whole.width) / pageWidth)
  const closer = found.kind === 'copy' && unsettled(seen, gain)
  // A small placement can be read once at native resolution. A second
  // overview would throw away exactly the pixels needed for refinement.
  const small = !(found.inverted || matrix.g || matrix.h || sx < 1 || sy < 1)
  if (
    found.kind === 'variant' ||
    !(small || closer) ||
    (whole.width === pageWidth && whole.height === pageHeight) ||
    source.options.region
  )
    return describe(found, seen)
  const { x, y, width, height } = around(found.corners, 6, { width: pageWidth, height: pageHeight })
  const native = small && width <= 800 && height <= 800
  if (Math.min(width, height) < 36 || !(native || closer)) return describe(found, seen)
  const patch = await crop(x, y, width, height)
  const at = moved(matrix, -x, -y)
  const fine = confirm(
    input,
    patch,
    rescale(at, sx, sy, patch.width / width, patch.height / height),
  )
  if (fine.matched < 6 || fine.same < found.same * 0.9) return describe(found, seen)
  const again = shift(input, patch, fine.m)
  if (!native) return describe(found, again)
  fine.m.tx += x
  fine.m.ty += y
  return describe(result(p, { ...w, width: pageWidth, height: pageHeight }, fine, false), again)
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
