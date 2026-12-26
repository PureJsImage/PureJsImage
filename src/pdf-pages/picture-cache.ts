import type { Area } from '../engine/types.ts'
import { noInk } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
import type { Matrix } from '../readers/pdf/pages.ts'
import { type Dict, type Stream, stream } from '../readers/pdf/syntax.ts'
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
import { pageColors } from './state.ts'

const between = (pic: Picture): Picture => ({
  ...pic,
  smooth: true,
  ...(pic.mask && { mask: between(pic.mask) }),
})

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
      const [loaded, damage] = await file.damages(() =>
        loadPicture(file, source, resources, fit, room),
      )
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
