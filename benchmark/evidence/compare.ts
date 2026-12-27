import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { extname } from 'node:path'
import sharp from 'sharp'
import type { Box, Grid } from './truth.ts'

/** A gray picture. 0 is black and 255 is white. */
export interface Gray {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array
}
export type Match = { readonly ok: true } | { readonly ok: false; readonly reason: string }
const no = (reason: string): Match => ({ ok: false, reason })

const mostBytes = 4 * 1024 * 1024
interface Drawn extends Gray {
  readonly soft: Float32Array
}
const pages = new Map<string, Drawn | undefined>()

/** Draws one page with Poppler, or decodes a photo. `scale` is dots for each point or pixel. undefined when there is no such page. */
export async function draw(file: string, page: number | undefined, scale: number) {
  const key = `${file}\n${page}\n${scale}\n${statSync(file).mtimeMs}`
  // Keep the pages that are read for every number when a new page arrives.
  if (pages.has(key)) {
    const hit = pages.get(key)
    pages.delete(key)
    pages.set(key, hit)
    return hit
  }
  const oldest = pages.keys().next()
  if (pages.size >= 60 && !oldest.done) pages.delete(oldest.value)
  const picture = page === undefined ? await photo(file, scale) : pdfPage(file, page, 72 * scale)
  const drawn = picture && { ...picture, soft: soften(picture) }
  pages.set(key, drawn)
  return drawn
}
function pdfPage(file: string, page: number, dpi: number): Gray | undefined {
  const { status, stdout, error } = spawnSync(
    'pdftoppm',
    ['-gray', '-r', dpi.toFixed(2), '-f', String(page), '-l', String(page), file],
    { maxBuffer: 256 * 1024 * 1024 },
  )
  if (error) throw new Error('The scorer needs pdftoppm from Poppler', { cause: error })
  const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(stdout.subarray(0, 64).toString('latin1'))
  if (status !== 0 || !header) return undefined
  const width = Number(header[1])
  const height = Number(header[2])
  return {
    width,
    height,
    data: stdout.subarray(header[0].length, header[0].length + width * height),
  }
}
async function photo(file: string, scale: number): Promise<Gray> {
  const { width, height } = await sharp(file).metadata()
  return decode(
    file,
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  )
}
async function decode(file: string, width: number, height: number): Promise<Gray> {
  const data = await sharp(file)
    .flatten({ background: 'white' })
    .toColourspace('srgb')
    .resize(width, height, { fit: 'fill' })
    .greyscale()
    .extractChannel(0)
    .raw({ depth: 'uchar' })
    .toBuffer()
  return { width, height, data }
}
/** The size of a page in points or of a photo in pixels. */
export async function sizeOf(file: string, page: number | undefined) {
  if (page === undefined) {
    const { width, height } = await sharp(file).metadata()
    return { width, height }
  }
  return draw(file, page, 1)
}

/** Averages each pixel with its neighbors. Programs smooth the edges of letters in different ways. */
function soften({ width, height, data }: Gray): Float32Array {
  const across = new Float32Array(width * height)
  const out = new Float32Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const here = data[i] ?? 0
      across[i] =
        ((x > 0 ? (data[i - 1] ?? 0) : here) + here + (x < width - 1 ? (data[i + 1] ?? 0) : here)) /
        3
    }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const here = across[i] ?? 0
      const above = y > 0 ? (across[i - width] ?? 0) : here
      const below = y < height - 1 ? (across[i + width] ?? 0) : here
      out[i] = (above + here + below) / 3
    }
  return out
}

interface Plane {
  readonly width: number
  readonly height: number
  readonly data: Float32Array
}
interface Part {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
/** How alike a part of the small picture and the page are when the picture lies at (left, top). 1 is the same. */
function likeness(small: Plane, page: Plane, left: number, top: number, part: Part) {
  let a = 0
  let b = 0
  let aa = 0
  let bb = 0
  let ab = 0
  const count = part.width * part.height
  for (let y = part.y; y < part.y + part.height; y++) {
    let i = y * small.width + part.x
    let j = (y + top) * page.width + part.x + left
    for (let x = 0; x < part.width; x++, i++, j++) {
      const u = small.data[i] ?? 0
      const v = page.data[j] ?? 0
      a += u
      b += v
      aa += u * u
      bb += v * v
      ab += u * v
    }
  }
  const spread = (aa - (a * a) / count) * (bb - (b * b) / count)
  return spread <= 1e-3 * count * count ? 0 : (ab - (a * b) / count) / Math.sqrt(spread)
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

/** A place on a page of a file, or in a photo when there is no page. */
export interface Spot {
  readonly file: string
  readonly page: number | undefined
  readonly box: Box
}

/**
 * Says whether a small picture shows `spot`, which is the box of the answer. The picture has to look like that place, and the
 * true value inside of it has to look the same too. It also has to look more like this place than like the best other places
 * of the page and than `rivals`, the places of the other values. Numbers in one column often differ in one digit only.
 */
export async function showsPlace(
  picture: string,
  spot: Spot,
  value: Box,
  rivals: readonly Spot[],
): Promise<Match> {
  const seen = await measurePlace(picture, spot, value, rivals)
  if (typeof seen === 'string') return no(seen)
  const { like, inside, other } = seen
  // These limits were set with 2,112 true pictures of the values here, drawn by Poppler, Cairo and Ghostscript with 72 to 300
  // dots per inch and cut in five ways, and 1,835 pictures of places near them. All true ones pass. Nine others pass too, and
  // show the same number in the next row. `limits.ts` tries them again.
  if (like < 0.6) return no(`the picture does not show the box (likeness ${like.toFixed(2)})`)
  if (inside < 0.75)
    return no(`the value in the picture is not the one on the page (likeness ${inside.toFixed(2)})`)
  return other > inside + 0.06 ? no('the picture shows another place') : { ok: true }
}
/** How much the picture looks like the box, how much its value looks like the true one, and like the best other place. */
export async function measurePlace(
  picture: string,
  spot: Spot,
  value: Box,
  rivals: readonly Spot[],
) {
  const problem = await unusable(picture)
  if (problem) return problem
  const { file, page, box } = spot
  const size = await sizeOf(file, page)
  if (!size) return 'the file has no such page'
  const given = await sharp(picture).metadata()
  const width = (box[2] - box[0]) * size.width
  const height = (box[3] - box[1]) * size.height
  const shape = given.width / given.height / (width / height)
  if (shape > 1.3 || shape < 1 / 1.3) return 'the picture has another shape than the box'
  const dots = given.width / width
  // A page has 110 dots per inch for the whole box and up to 150 for the value. A photo has its own dots.
  const [most, finest] = page === undefined ? [1, 1] : [110 / 72, 150 / 72]
  const wanted = Math.min(
    most,
    Math.sqrt(24_000 / (width * height)),
    Math.max(1.25 * dots, 0.4 * most),
  )
  const coarse = await lay(picture, spot, value, stepped(wanted, most))
  // A number is small, so it gets all of its dots. A whole photo does not need more than the coarse step.
  const inner = (value[2] - value[0]) * size.width * (value[3] - value[1]) * size.height
  const enough = Math.min(clamp(dots, finest / 2, finest), Math.sqrt(24_000 / inner))
  const fine = await lay(picture, spot, value, stepped(enough, finest))
  if (!coarse || !fine) return 'the file has no such page'

  const { small, sheet, all, part, left, top } = coarse
  const nearX = Math.max(2, Math.round(0.02 * small.width))
  const nearY = Math.max(2, Math.round(0.05 * small.height))
  const here = around(small, sheet, all, left, top, nearX, nearY)
  // Where else on the page does the value look like this? The coarse dots find the places, the fine dots compare them.
  const down: (readonly [number, number, number])[] = []
  for (let y = -part.y; y <= sheet.height - part.y - part.height; y++)
    if (Math.abs(y - here.y) > part.height / 2)
      down.push([likeness(small, sheet, here.x, y, part), here.x, y])
  const across: (readonly [number, number, number])[] = []
  for (let x = -part.x; x <= sheet.width - part.x - part.width; x++)
    if (Math.abs(x - here.x) > part.width / 2)
      across.push([likeness(small, sheet, x, here.y, part), x, here.y])
  const grow = fine.sheet.width / sheet.width
  const inside = around(fine.small, fine.sheet, fine.part, here.x * grow, here.y * grow, 3, 3).like
  let other = -1
  const compare = (page: Plane, x: number, y: number) => {
    other = Math.max(other, around(fine.small, page, fine.part, x, y, 3, 3).like)
  }
  for (const list of [down, across])
    for (const [, x, y] of list.toSorted((a, b) => b[0] - a[0]).slice(0, 12))
      compare(fine.sheet, x * grow, y * grow)
  for (const rival of rivals) {
    const drawn = await draw(rival.file, rival.page, fine.scale)
    if (!drawn) continue
    const page = { ...drawn, data: drawn.soft }
    const y = ((rival.box[1] + rival.box[3]) / 2) * page.height - fine.part.y - fine.part.height / 2
    // Numbers of different lengths stand in line at the left or at the right.
    compare(page, rival.box[0] * page.width - fine.part.x, y)
    compare(page, rival.box[2] * page.width - fine.part.x - fine.part.width, y)
  }
  return { like: here.like, inside, other }
}

/** In steps, so that a page is not drawn again for each value on it. */
const stepped = (wanted: number, most: number) =>
  most * 1.25 ** Math.floor(Math.log(wanted / most) / Math.log(1.25) + 1e-9)

/** The page and the picture in the same dots, and where the picture and the true value should lie. */
async function lay(picture: string, { file, page, box }: Spot, value: Box, scale: number) {
  const drawn = await draw(file, page, scale)
  if (!drawn) return undefined
  const sheet: Plane = { width: drawn.width, height: drawn.height, data: drawn.soft }
  const width = clamp(Math.round((box[2] - box[0]) * sheet.width), 4, sheet.width)
  const height = clamp(Math.round((box[3] - box[1]) * sheet.height), 4, sheet.height)
  const small: Plane = { width, height, data: soften(await decode(picture, width, height)) }
  const edgeX = width >= 12 ? 2 : 0
  const edgeY = height >= 12 ? 2 : 0
  const x = clamp(Math.round((value[0] - box[0]) * sheet.width) - 1, 0, width - 4)
  const y = clamp(Math.round((value[1] - box[1]) * sheet.height) - 1, 0, height - 4)
  return {
    ...{ small, sheet, scale },
    left: Math.round(box[0] * sheet.width),
    top: Math.round(box[1] * sheet.height),
    // Without the outermost dots. A line of a table right beside the box can lie inside of it when the page is drawn with fewer dots.
    all: { x: edgeX, y: edgeY, width: width - 2 * edgeX, height: height - 2 * edgeY },
    part: {
      ...{ x, y },
      width: clamp(Math.round((value[2] - box[0]) * sheet.width) + 1 - x, 4, width - x),
      height: clamp(Math.round((value[3] - box[1]) * sheet.height) + 1 - y, 4, height - y),
    },
  }
}
/** The best likeness when the picture may be moved by a few dots. Programs round the edges of a cut in different ways. */
function around(
  small: Plane,
  sheet: Plane,
  part: Part,
  left: number,
  top: number,
  dx: number,
  dy: number,
) {
  const x0 = Math.round(left)
  const y0 = Math.round(top)
  const best = { like: -1, x: x0, y: y0 }
  for (let y = y0 - dy; y <= y0 + dy; y++) {
    if (y + part.y < 0 || y + part.y + part.height > sheet.height) continue
    for (let x = x0 - dx; x <= x0 + dx; x++) {
      if (x + part.x < 0 || x + part.x + part.width > sheet.width) continue
      const like = likeness(small, sheet, x, y, part)
      if (like > best.like) Object.assign(best, { like, x, y })
    }
  }
  return best
}

async function unusable(picture: string) {
  const info = statSync(picture, { throwIfNoEntry: false })
  if (!info?.isFile()) return 'the picture file is missing'
  if (info.size > mostBytes) return 'the picture file is larger than 4 MiB'
  if (!['.png', '.jpg', '.jpeg', '.webp'].includes(extname(picture).toLowerCase()))
    return 'the picture has to be PNG, JPEG or WebP'
  try {
    const { width, height, format } = await sharp(picture).metadata()
    // The name does not decide. An SVG file could load other files.
    if (!['png', 'jpeg', 'webp'].includes(format)) return 'the picture has to be PNG, JPEG or WebP'
    if (Math.max(width, height) < 24 || Math.min(width, height) < 10)
      return 'the picture is too small to read'
    if (width * height > 25_000_000) return 'the picture is too large'
    await sharp(picture).stats()
  } catch {
    return 'the picture cannot be opened'
  }
  return undefined
}

/** Says whether a gray picture shows these samples of a grid: one square for each sample, bright means high. */
export async function showsSamples(picture: string, grid: Grid, part: Part): Promise<Match> {
  const problem = await unusable(picture)
  if (problem) return no(problem)
  const given = await sharp(picture).metadata()
  const cell = given.width / part.width
  if (Math.abs(given.height / part.height / cell - 1) > 0.12)
    return no(`the picture has another shape than ${part.width} × ${part.height} samples`)
  if (cell < 1) return no('the picture has less than one pixel for each sample')
  const pixels = await decode(picture, given.width, given.height)
  const seen = new Float64Array(part.width * part.height)
  for (let row = 0; row < part.height; row++)
    for (let column = 0; column < part.width; column++)
      seen[row * part.width + column] = middle(pixels, part, column, row)
  const here = agreement(seen, grid, part)
  if (here < 0.9)
    return no(`the picture does not show these samples (agreement ${here.toFixed(2)})`)
  for (let dy = -3; dy <= 3; dy++)
    for (let dx = -3; dx <= 3; dx++) {
      const moved = { ...part, x: part.x + dx, y: part.y + dy }
      if ((dx || dy) && agreement(seen, grid, moved) > here + 0.002)
        return no('the picture shows samples next to the place')
    }
  return { ok: true }
}
/** The mean of the inner part of one square, so that smoothed edges do not count. */
function middle({ width, height, data }: Gray, part: Part, column: number, row: number) {
  const x0 = Math.floor(((column + 0.25) * width) / part.width)
  const x1 = Math.max(x0 + 1, Math.ceil(((column + 0.75) * width) / part.width))
  const y0 = Math.floor(((row + 0.25) * height) / part.height)
  const y1 = Math.max(y0 + 1, Math.ceil(((row + 0.75) * height) / part.height))
  let sum = 0
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += data[y * width + x] ?? 0
  return sum / ((x1 - x0) * (y1 - y0))
}
/** The higher one of the correlations of values and of ranks. Ranks allow any scale from dark to bright. */
function agreement(seen: Float64Array, grid: Grid, part: Part) {
  const a: number[] = []
  const b: number[] = []
  for (let row = 0; row < part.height; row++)
    for (let column = 0; column < part.width; column++) {
      const x = part.x + column
      const y = part.y + row
      if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) continue
      const value = grid.values[y * grid.width + x]
      if (value === null || value === undefined) continue
      a.push(seen[row * part.width + column] ?? 0)
      b.push(value)
    }
  if (a.length < 0.4 * seen.length || a.length < 6) return 0
  return Math.max(correlation(a, b), correlation(ranks(a), ranks(b)))
}
function correlation(a: readonly number[], b: readonly number[]) {
  const n = a.length
  const meanA = a.reduce((sum, v) => sum + v, 0) / n
  const meanB = b.reduce((sum, v) => sum + v, 0) / n
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < n; i++) {
    const u = (a[i] ?? 0) - meanA
    const v = (b[i] ?? 0) - meanB
    ab += u * v
    aa += u * u
    bb += v * v
  }
  return aa * bb > 0 ? ab / Math.sqrt(aa * bb) : 0
}
function ranks(values: readonly number[]) {
  const order = values.map((_, i) => i).sort((i, j) => (values[i] ?? 0) - (values[j] ?? 0))
  const out = new Array<number>(values.length).fill(0)
  for (let i = 0; i < order.length; ) {
    let end = i
    while (end < order.length && values[order[end] ?? 0] === values[order[i] ?? 0]) end++
    for (let k = i; k < end; k++) out[order[k] ?? 0] = (i + end - 1) / 2
    i = end
  }
  return out
}
