import { measurementBuild } from '../analysis/measurements/build-id.generated.ts'
import type { Area } from '../engine/types.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { modelSize, type SizeOptions, tokensOf } from '../view/model-sizes.ts'
import { mostText } from './check.ts'
import { crossing } from './crossed.ts'
import { checkDrawing } from './number-marks.ts'
import type { Paper } from './paper.ts'
import { wordsIn } from './picture.ts'
import type { Turn } from './turn.ts'
import type { Citation, CitedRegion, CitedRole } from './types.ts'
import { visibilityNote } from './visibility.ts'

export const madeBy = `purejsimage ${measurementBuild.packageVersion}`

export const notToSee =
  'Nothing is to be seen at this place. Its words are stored in the file but do not show.'

/** A part before its pixels are looked at. */
export interface Part extends Area {
  readonly role: CitedRole
  /** Set for a name on a page before the one of the value. */
  readonly page?: number
}

/** Whole pixels around a rectangle, inside the page. */
export function outward(
  { x, y, width, height }: Area,
  page: { readonly width: number; readonly height: number },
): Area {
  const left = Math.max(0, Math.min(page.width - 1, Math.floor(x + 1e-6)))
  const top = Math.max(0, Math.min(page.height - 1, Math.floor(y + 1e-6)))
  const right = Math.max(left + 1, Math.min(page.width, Math.ceil(x + width - 1e-6)))
  const bottom = Math.max(top + 1, Math.min(page.height, Math.ceil(y + height - 1e-6)))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** What the whole page costs in the size that a model takes. */
export function pageTokens(size: Citation['size'], { for: model }: SizeOptions) {
  const limits = modelSize(model === undefined ? {} : { for: model })
  let low = 1
  let high = limits.maxEdge
  const at = (width: number) => ({
    width,
    height: Math.max(1, Math.ceil((width * size.height) / size.width)),
  })
  const good = (width: number) => {
    const shown = at(width)
    return (
      shown.height <= limits.maxEdge &&
      tokensOf(shown.width, shown.height, limits) <= limits.maxTokens
    )
  }
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (good(middle)) low = middle
    else high = middle - 1
  }
  const shown = at(low)
  return tokensOf(shown.width, shown.height, limits)
}

/** The citation of parts of one page, with their words and a check of their pixels. */
export async function citePage(
  paper: Paper,
  {
    file,
    page,
    parts,
    find,
    row,
    heading,
    turn,
    notes,
  }: {
    readonly file: Citation['file']
    readonly page: number
    readonly parts: readonly Part[]
    readonly find?: string | undefined
    readonly row?: Citation['row'] | undefined
    readonly heading?: Citation['heading'] | undefined
    readonly turn?: Turn | undefined
    readonly notes: readonly string[]
  },
  platform: FormatPlatform,
): Promise<Citation> {
  const size = await paper.grid(page)
  const { words } = await paper.text(page)
  const boxes = parts.map((part) => outward(part, size))
  const drawing = words.length ? await paper.colors(page) : undefined
  if (drawing && boxes[0]) checkDrawing(drawing, words, boxes[0], turn)
  const pixels = await paper.pixels(page, boxes, platform)
  let strike: string | undefined
  let long = false
  const regions = parts.map(({ role }, i): CitedRegion => {
    const box = boxes[i] ?? { x: 0, y: 0, width: 1, height: 1 }
    const inside = wordsIn(words, box)
    if (
      !strike &&
      inside.length &&
      (role === 'place' ||
        role === 'label' ||
        role === 'heading' ||
        ((row || heading) && role === 'title'))
    ) {
      const line =
        role === 'place' || row || heading
          ? crossing(drawing, inside, turn, paper.rules.get(`${page} 0`))
          : undefined
      const note = line ?? visibilityNote(drawing, inside, words)
      strike =
        note && role !== 'place'
          ? `Check the ${role === 'label' ? 'row name' : role}. ${note}`
          : note
    }
    const all = inside.map(({ text }) => text).join(' ')
    const text = all.slice(0, mostText)
    if (text.length < all.length) long = true
    const check = pixels[i]?.check
    return { role, ...box, ...(text ? { text } : {}), ...(check ? { pixels: check } : {}) }
  })
  return {
    citation: 1,
    file: { ...file },
    picture: { page },
    size: { width: size.width, height: size.height },
    regions,
    ...(find === undefined ? {} : { find }),
    ...(row === undefined ? {} : { row }),
    ...(heading === undefined ? {} : { heading }),
    ...(turn ? { turn } : {}),
    notes: [
      ...notes,
      ...(strike ? [strike] : []),
      ...(long ? [`Only the first ${mostText} letters of the words of a part are kept.`] : []),
      ...(pixels[0]?.empty && regions[0]?.text ? [notToSee] : []),
      ...(pixels.every(({ check }) => check)
        ? []
        : ['The pixels of a part cannot be checked later. It is too large, or it does not draw.']),
    ],
    madeBy,
  }
}

export const withNotes = (citation: Citation, more: readonly string[]): Citation =>
  more.length ? { ...citation, notes: [...citation.notes, ...more] } : citation
