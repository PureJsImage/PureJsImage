import type { Area } from '../engine/types.ts'
import { ImageError } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { type EncodedPicture, encodeShown, type Flat } from '../view/encode-shown.ts'
import { type ModelSize, modelSize, type SizeOptions, tokensOf } from '../view/model-sizes.ts'
import {
  formulas,
  fromFile,
  type PositionFormula,
  type Grid as ShownGrid,
  toFile,
} from '../view/positions.ts'
import { type Composition, compose, gap } from './compose.ts'
import { showNearby, strikeNote } from './crossed.ts'
import { namesOnly } from './page-search.ts'
import { type Paper, textsOf, unionOf, type Word } from './paper.ts'
import { mostPixels, type Rgb, readRgb } from './pixels.ts'
import { type Turn, turnPixels, upright, uprightSize } from './turn.ts'
import type { Citation, CitedPicture, CitedRegion, CitedRole, PictureOptions } from './types.ts'

/** Cached pictures share only the functions that map points back to the file. */
export function copyPicture(picture: CitedPicture): CitedPicture {
  return {
    ...picture,
    bytes: new Uint8Array(picture.bytes),
    place: { ...picture.place },
    position: picture.position.map(
      (part): PositionFormula => ({
        ...part,
        ...(part.px ? { px: [...part.px] } : {}),
        ...(part.py ? { py: [...part.py] } : {}),
      }),
    ),
  }
}

const gapColor = 176

/** One byte for each pixel when all of them are gray. */
export function flatOf({ data, width, height }: Rgb): Flat {
  for (let i = 0; i < data.length; i += 3)
    if (data[i] !== data[i + 1] || data[i] !== data[i + 2])
      return { data, channels: 3, format: 'rgb8' }
  const gray = new Uint8Array(width * height)
  for (let i = 0; i < gray.length; i++) gray[i] = data[3 * i] ?? 0
  return { data: gray, channels: 1, format: 'gray8' }
}

const middleOf = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[values.length >> 1]

const inside = (word: Area, { x, y, width, height }: Area) => {
  const h = word.x + word.width / 2
  const v = word.y + word.height / 2
  return h >= x && h < x + width && v >= y && v < y + height
}

/** The words whose middle lies in a part, in reading order. */
export const wordsIn = (words: readonly Word[], part: Area) =>
  words.filter((word) => inside(word, part))

/** The smallest usual height of a word among the parts that matter most. */
function lettersOf(regions: readonly CitedRegion[], words: readonly Word[], turn: Turn) {
  const sizes: number[] = []
  for (const part of regions) {
    if (part.role !== 'place' && part.role !== 'label' && part.role !== 'heading') continue
    const own = wordsIn(words, part)
    const size = middleOf(own.map(({ width, height }) => (turn % 180 ? width : height)))
    if (size) sizes.push(size)
  }
  return sizes.length ? Math.min(...sizes) : undefined
}

const names: Record<CitedRole, string> = {
  place: 'the place',
  label: 'its row label',
  row: 'its row',
  heading: 'the headings above it',
  title: 'the title',
  context: 'what it belongs to',
}

function listed(roles: ReadonlySet<CitedRole>) {
  const shown = [...roles].map((role) => names[role])
  const last = shown.pop()
  return shown.length ? `${shown.join(', ')} and ${last}` : `${last}`
}

function sentence(
  { roles, narrow, small }: Composition,
  capped: boolean,
  { file, picture, regions, turn }: Pick<Citation, 'file' | 'picture' | 'regions' | 'turn'>,
) {
  const parts = listed(new Set(roles))
  const missing = new Set(regions.map(({ role }) => role).filter((role) => !roles.includes(role)))
  // The label and the value of a row can stand next to each other without the rest of it.
  missing.delete('row')
  return [
    `Page ${picture.page} of ${file.name ?? 'the file'}: ${parts}.`,
    ...(roles.length > 1 ? ['A gray line stands where parts of the page are left out.'] : []),
    ...(narrow ? ['Other parts of the row are left out.'] : []),
    ...(missing.size ? [`Left out for the budget: ${listed(missing)}.`] : []),
    ...(turn ? [`The page is turned ${turn} degrees clockwise here.`] : []),
    ...(capped
      ? ['A picture on this page is too large to draw this part any larger.']
      : small
        ? ['The letters are small here. Raise "maxTokens" to read them.']
        : []),
  ].join(' ')
}

/** Rows and columns of the page behind a pixel of an upright picture. */
function positions(grid: ShownGrid, page: ShownGrid, turn: Turn, pieces: Composition['pieces']) {
  // The turn is a swap of the axes and a mirror, which the formulas of a view know.
  const turned: ShownGrid = {
    ...grid,
    ...(turn === 90 || turn === 180 ? { flipX: true } : {}),
    ...(turn === 270 || turn === 180 ? { flipY: true } : {}),
  }
  const swap = turn === 90 || turn === 270
  const change = ({ x, y }: { x: number; y: number }) => (swap ? { x: y, y: x } : { x, y })
  return {
    position: formulas(turned, pieces).map(
      ({ x, y, ...range }): PositionFormula =>
        swap ? { ...range, x: y, y: x } : { ...range, x, y },
    ),
    toFile(px: number, py: number) {
      const { x, y } = toFile(turned, pieces, px, py)
      return change({ x, y })
    },
    fromFile(x: number, y: number) {
      if (x < 0 || y < 0 || x >= page.width || y >= page.height) return
      const { x: across, y: down } = change({ x, y })
      return fromFile(turned, pieces, across, down)
    },
  }
}

export interface Made {
  readonly picture: CitedPicture
  /** Warnings of the drawing. Some can be about a part of the page between the shown ones. */
  readonly warnings: readonly string[]
}

/** Read the pieces from one drawing, unless they lie very far apart on a large page. */
async function drawPieces(
  paper: Paper,
  page: number,
  { across, pieces }: Composition,
  signal: AbortSignal | undefined,
) {
  const areas = pieces.map(({ draw }) => draw)
  const strips = namesOnly.has(paper) && (await paper.strips(page, across, areas))
  if (strips) return { parts: strips, warnings: [] }
  const around = unionOf(areas)
  const shared =
    around && around.width * around.height <= mostPixels
      ? await paper.draw(page, across, around)
      : undefined
  const parts: Rgb[] = []
  const warnings = shared ? [...textsOf(shared)] : []
  for (const area of areas) {
    const drawn = shared ?? (await paper.draw(page, across, area))
    if (!shared) warnings.push(...textsOf(drawn))
    const from = shared && around ? around : area
    parts.push(await readRgb(drawn, { ...area, x: area.x - from.x, y: area.y - from.y }, signal))
  }
  return { parts, warnings }
}

// Different cells of a row can show exactly the same strips. Only the encoded
// pixels and drawing warnings are shared. Each citation keeps its own coordinates.
interface Drawing extends EncodedPicture {
  readonly warnings: readonly string[]
}
const pictures = new WeakMap<Paper, { page: number; left: number; saved: Map<string, Drawing> }>()

async function encoded(
  composition: Composition,
  turn: Turn,
  { parts, warnings }: { parts: readonly Rgb[]; warnings: readonly string[] },
  platform: FormatPlatform,
  format: PictureOptions['format'],
): Promise<Drawing> {
  const { width, height, pieces } = composition
  const data = new Uint8Array(3 * width * height).fill(gapColor)
  for (const [i, { at }] of pieces.entries()) {
    const flat = parts[i]
    if (!flat) continue
    const part = turnPixels(flat, turn)
    for (let row = 0; row < at.height; row++)
      data.set(
        part.data.subarray(3 * row * at.width, 3 * (row + 1) * at.width),
        3 * ((at.y + row) * width + at.x),
      )
  }
  const { bytes, mimeType } = await encodeShown(
    flatOf({ width, height, data }),
    composition,
    platform,
    format,
  )
  return { bytes, mimeType, warnings }
}

/** Draw the parts of a citation of a page, below each other. */
export async function drawCited(
  paper: Paper,
  citation: Pick<Citation, 'file' | 'picture' | 'regions' | 'turn' | 'notes'>,
  platform: FormatPlatform,
  options: SizeOptions & Pick<PictureOptions, 'format' | 'fonts'>,
  signal?: AbortSignal,
): Promise<Made> {
  const { picture, regions, turn = 0 } = citation
  const page = picture.page ?? 1
  const grid = await paper.grid(page)
  const size: ModelSize = modelSize(options)
  const { words } = await paper.text(page).catch(() => ({ words: [] }))
  const points = paper.points(page)
  const shownParts = strikeNote(citation.notes) ? showNearby(regions, words, turn) : regions
  const composed = (most?: number) =>
    compose(shownParts, { ...grid, ratio: points.height / points.width }, size, {
      turn,
      letters: lettersOf(regions, words, turn),
      words,
      ...(most === undefined ? {} : { most }),
    })
  let composition = composed()
  // A very large picture of the page opens only when it is drawn much smaller. Otherwise the drawing
  // stops, or leaves the picture out and says that a smaller width shows it.
  const larger = composition.across > grid.width
  let cache = options.fonts ? undefined : pictures.get(paper)
  if (!options.fonts && namesOnly.has(paper) && cache?.page !== page) {
    cache = { page, left: 512 * 1024, saved: new Map() }
    pictures.set(paper, cache)
  }
  const key =
    cache &&
    JSON.stringify([
      turn,
      options.format,
      composition.across,
      composition.width,
      composition.height,
      composition.pieces.map(({ draw, at }) => [draw, at]),
    ])
  let image = key ? cache?.saved.get(key) : undefined
  let capped = false
  if (image) image = { ...image, bytes: new Uint8Array(image.bytes) }
  else {
    const first = await drawPieces(paper, page, composition, signal).catch((error: unknown) => {
      const isLimit =
        error instanceof ImageError &&
        (error.code === 'LIMIT_EXCEEDED' || error.code === 'UNSUPPORTED_OPERATION')
      if (!isLimit || !larger) throw error
      return undefined
    })
    const leftOut = first?.warnings.some((text) => text.includes('at a smaller width'))
    const drawn = larger && leftOut ? undefined : first
    capped = !drawn
    if (capped) composition = composed(grid.width)
    const pixels = drawn ?? (await drawPieces(paper, page, composition, signal))
    image = await encoded(composition, turn, pixels, platform, options.format)
    if (!capped && cache && key && cache.saved.size < 32) {
      const cost = image.bytes.length + 2 * (key.length + image.warnings.join('').length)
      if (cost <= cache.left) {
        cache.saved.set(key, image)
        cache.left -= cost
      }
    }
  }
  const { bytes, mimeType, warnings } = image
  const { width, height, pieces } = composition
  const flat = uprightSize(grid, turn)
  const shown = positions(flat, grid, turn, pieces)
  return {
    warnings,
    picture: Object.freeze({
      bytes,
      mimeType,
      width,
      height,
      tokens: tokensOf(width, height, size),
      place: placeIn(composition, upright(regions[0] ?? { x: 0, y: 0, ...grid }, grid, turn)),
      shows: sentence(composition, capped, citation),
      ...shown,
    }),
  }
}

/** The rectangle of the picture that shows the place. A close line below can cut its empty edge. */
function placeIn({ pieces }: Composition, place: Area): Area {
  const middle = { x: place.x + place.width / 2, y: place.y + place.height / 2 }
  const piece =
    pieces.find(
      ({ area }) =>
        middle.x >= area.x &&
        middle.x <= area.x + area.width &&
        middle.y >= area.y &&
        middle.y <= area.y + area.height,
    ) ?? pieces[0]
  if (!piece) return place
  const { area, at } = piece
  const across = (x: number) =>
    at.x + Math.max(0, Math.min(at.width, ((x - area.x) * at.width) / area.width))
  const down = (y: number) =>
    at.y + Math.max(0, Math.min(at.height, ((y - area.y) * at.height) / area.height))
  const x = Math.floor(across(place.x))
  const y = Math.floor(down(place.y))
  return {
    x,
    y,
    width: Math.ceil(across(place.x + place.width)) - x,
    height: Math.ceil(down(place.y + place.height)) - y,
  }
}

export { gap }
