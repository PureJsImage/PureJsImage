import type { Area } from '../engine/types.ts'
import { noInk, spaceOf } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
import { type Figure, info, type Matrix } from '../readers/pdf/pages.ts'
import { samples } from '../readers/pdf/rows.ts'
import { bound, type Dict, type Stream, stream } from '../readers/pdf/syntax.ts'
import type { Room } from './path.ts'
import {
  covers,
  type Fit,
  finish,
  fitOwn,
  fitPart,
  fitTo,
  loadPicture,
  type Picture,
  place,
  refit,
} from './pictures.ts'
import type { Placement } from './placement.ts'
import { type Grid, Shrinker } from './shrink.ts'
import { pageColors } from './state.ts'

const between = (pic: Picture): Picture => ({
  ...pic,
  smooth: true,
  ...(pic.mask && { mask: between(pic.mask) }),
})

/** A 600 dpi scan drawn at about 300 dpi. Keep only the cells on the page.
 * JPEG gives one sample for each pair of rows. Flate gives the original rows. */
async function halfScan(
  file: File,
  source: Stream,
  resources: Dict,
  fit: Fit,
  room: Room,
): Promise<Picture | undefined> {
  const { dict } = source
  if (dict.has('Mask') || dict.has('SMask') || dict.has('SMaskInData')) return
  const spec = info(file, source)
  const { width, height, encoding } = spec
  const jpeg = encoding === 'DCTDecode'
  if ((!jpeg && encoding !== 'FlateDecode') || spec.bits !== 8 || spec.stencil) return
  const columns = fit.columns(width),
    rows = fit.rows(height)
  if (!columns || !rows) return
  // The page matrix can put an exact pair a fraction below 2.
  const ratio = Math.min(columns.step, rows.step)
  if (ratio < 2 - 1e-9 || ratio >= 4) return
  // Keep the same largest result as a 160 MP picture drawn at a quarter of each side.
  if (columns.count * rows.count > 10_000_000) return
  const space = await spaceOf(file, dict, resources)
  if (space.kind !== 'gray' && space.kind !== 'rgb') return
  const fig: Figure = {
    ...spec,
    source,
    resources,
    page: 1,
    index: 0,
    matrix: [1, 0, 0, 1, 0, 0],
    color: [],
    clip: [0, 0, 1, 1],
    mode: 0,
    unsafe: false,
  }
  const w = columns.count,
    h = rows.count
  room.take(4 * w * h)
  // Cell boundaries, two rows of RGB sums and a band of up to 32 rows.
  const scratch = 80 * w + 32 * h
  bound(scratch + 8 * width * 32 <= room.left)
  const by = jpeg ? 2 : 1
  const scale = ({ start, step, count }: Grid) => ({ start: start / by, step: step / by, count })
  const gray = !jpeg && space.kind === 'gray' && !space.profile && !dict.has('Decode')
  const small = new Shrinker(scale(columns), scale(rows), width / by, height / by, gray ? 1 : 3)
  if (jpeg) {
    file.budget.charge(width * height)
    const { jpegRgb } = await import('../readers/pdf/jpeg.ts')
    const bytes = Math.min(file.workingBytes, room.left - scratch)
    const stride = Math.ceil(width / 2)
    for await (const data of jpegRgb(file, fig, space, 2, undefined, 32, { bytes }))
      small.add(data, data.length / (3 * stride), stride)
  } else {
    const input = await samples(file, fig, false, undefined, gray)
    const { turns } = file.budget
    try {
      for (let y = 0; y < height; y += 32) {
        if (turns.due) await turns.next()
        const count = Math.min(32, height - y)
        small.add(await input.read(0, y, width, count, undefined, turns.signal), count, width)
      }
    } finally {
      await input.close()
    }
  }
  return {
    width: w,
    height: h,
    pixels: small.pixels,
    alpha: undefined,
    stencil: false,
    smooth: file.get(dict.get('Interpolate')) === true,
    back: [1, 0, 0, 1, 0, 0],
    first: [columns.start / columns.step, rows.start / rows.step],
  }
}

/** Smaller pictures are made as a whole. */
const leastPart = 1 << 20
/** A larger picture is not read again for a place between two pixels. */
const mostAgain = 4_000_000
/** These are decoded in one go, whatever part is needed. */
const encodings = new Set(['DCTDecode', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode'])

/** A picture of which only a part was made, for its first place on the page. */
interface Part {
  readonly key: string
  readonly fit: Fit
  readonly picture: Picture
  /** What reading it took from the limits. */
  readonly memory: number
  readonly work: number
}
interface Cache {
  readonly pictures: Map<string, Picture>
  /** By the size of the picture on the page. */
  readonly parts: Map<string, Part>
}
const empty = (): Cache => ({ pictures: new Map(), parts: new Map() })
/** How many pixels of a region show a picture. */
function pixelsIn({ turned, columns, rows }: Placement, { x, y, width, height }: Area) {
  const [h, v] = turned ? [rows, columns] : [columns, rows]
  return (
    Math.max(0, Math.min(h.to, x + width) - Math.max(h.from, x)) *
    Math.max(0, Math.min(v.to, y + height) - Math.max(v.from, y))
  )
}

/**
 * The pictures of one page. A picture that occurs again is not read again if that can be avoided.
 * The result is undefined for a picture without ink. `region` is given when only a small part of the
 * page is drawn. Large pictures are made for that part only.
 */
export function pictures(file: File, room: Room) {
  const known = new Map<Stream, Map<Dict, Cache>>()
  return async (
    obj: Stream,
    resources: Dict,
    m: Matrix,
    spot: Placement | undefined,
    letter: boolean,
    region: Area | undefined,
  ): Promise<Picture | undefined> => {
    const entries = known.get(obj) ?? new Map<Dict, Cache>()
    const { pictures, parts } = entries.get(resources) ?? empty()
    known.set(obj, entries.set(resources, { pictures, parts }))
    const mask = stream(file.get(obj.dict.get('SMask'))) ?? stream(file.get(obj.dict.get('Mask')))
    const most = (side: string) =>
      Math.max(...[obj, mask].map((part) => Number(part && file.get(part.dict.get(side))) || 0))
    const width = most('Width'),
      height = most('Height')
    const fit = spot ? fitTo(spot, letter) : fitOwn(m, 1, true)
    const size = `${fit.across},${fit.down}`
    // The cells of a smaller picture depend on where it begins within a pixel.
    const key = `${size},${JSON.stringify([fit.columns(width), fit.rows(height)])}`
    const shown = spot
      ? (spot.columns.to - spot.columns.from) * (spot.rows.to - spot.rows.from)
      : Infinity
    // Letters and signs of a map occur in many places. Keep one with four samples for each
    // pixel, so that each place needs no more than their mean.
    const small = shown <= 4096 && fitOwn(m, 4, false)
    async function read(fit: Fit) {
      const dict = pageColors(file, resources, obj.dict, !!obj.inline)
      if (noInk(file, resources, dict.get('ColorSpace'))) return
      const source = dict === obj.dict ? obj : { ...obj, dict }
      const [loaded, damage] = await file.damages(async () => {
        if (width * height > 24_000_000 && width * height <= 160_000_000 && !mask) {
          const scan = await halfScan(file, source, resources, fit, room)
          if (scan) return scan
        }
        return loadPicture(file, source, resources, fit, room)
      })
      // What comes from damaged data needs its warning again.
      if (damage.length) file.kept?.pictures.clear()
      return { ...loaded, ...(damage.length && { damage }) }
    }
    const first = parts.get(size)
    const held = first && spot && region && covers(first.picture, spot, region) ? first : undefined
    let pic = held?.key === key ? held.picture : pictures.get(key)
    // Reading a large picture again takes long. Move the cells between two pixels instead.
    const canMove = width * height > mostAgain
    if (!pic && first && !held && !pictures.has(size))
      if (first.key === key || (canMove && !first.picture.alpha)) {
        // This place needs all of it. It counts for the limits as if this was known before.
        room.left += first.memory
        file.budget.bytes += first.work
        const whole = await read(first.fit)
        if (!whole) return
        finish(whole, first.fit)
        pictures.set(size, whole).set(first.key, whole)
        pic = pictures.get(key)
      }
    const twin = !pic && canMove ? (pictures.get(size) ?? held?.picture) : undefined
    if (twin && !twin.alpha) pic = between(twin)
    if (!pic) {
      const plain = small ? `${size} times 4` : size
      if (small) pic = pictures.get(plain)
      if (!pic) {
        const some =
          spot &&
          region &&
          !small &&
          !first &&
          !pictures.has(size) &&
          width * height >= leastPart &&
          2 * pixelsIn(spot, region) < shown &&
          encodings.has(file.filters(obj.dict).at(-1) ?? '')
        const [memory, work] = [room.left, file.budget.bytes]
        pic = await read(some ? fitPart(spot, region) : small || fit)
        if (!pic) return
        if (some && (pic.part || pic.mask?.part)) {
          finish(pic, fit)
          parts.set(size, {
            key,
            fit,
            picture: pic,
            memory: memory - room.left,
            work: work - file.budget.bytes,
          })
          return place(pic, m, spot)
        }
        pictures.set(plain, pic)
      }
      if (small) {
        pic = refit(pic, fit)
        room.take(pic.width * pic.height * 4)
      }
      finish(pic, fit)
      pictures.set(key, pic)
    }
    return place(pic, m, spot)
  }
}
