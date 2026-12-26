import { noInk } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
import type { Matrix } from '../readers/pdf/pages.ts'
import { type Dict, type Stream, stream } from '../readers/pdf/syntax.ts'
import type { Room } from './path.ts'
import { finish, fitOwn, fitTo, loadPicture, type Picture, place, refit } from './pictures.ts'
import type { Placement } from './placement.ts'
import { pageColors } from './state.ts'

const between = (pic: Picture): Picture => ({
  ...pic,
  smooth: true,
  ...(pic.mask && { mask: between(pic.mask) }),
})

/**
 * The pictures of one page. A picture that occurs again is not read again if that can be avoided.
 * The result is undefined for a picture without ink.
 */
export function pictures(file: File, room: Room) {
  const known = new Map<Stream, Map<Dict, Map<string, Picture>>>()
  return async (
    obj: Stream,
    resources: Dict,
    m: Matrix,
    spot: Placement | undefined,
    letter: boolean,
  ): Promise<Picture | undefined> => {
    const entries = known.get(obj) ?? new Map<Dict, Map<string, Picture>>()
    const cache = entries.get(resources) ?? new Map<string, Picture>()
    known.set(obj, entries.set(resources, cache))
    const mask = stream(file.get(obj.dict.get('SMask'))) ?? stream(file.get(obj.dict.get('Mask')))
    const most = (side: string) =>
      Math.max(...[obj, mask].map((part) => Number(part && file.get(part.dict.get(side))) || 0))
    const width = most('Width'),
      height = most('Height')
    const fit = spot ? fitTo(spot, letter) : fitOwn(m, 1, true)
    const size = `${fit.across},${fit.down}`
    // The cells of a smaller picture depend on where it begins within a pixel.
    const key = `${size},${JSON.stringify([fit.columns(width), fit.rows(height)])}`
    let pic = cache.get(key)
    // Reading this much again takes long. Move the cells between two pixels instead.
    const twin = !pic && width * height > 4_000_000 ? cache.get(size) : undefined
    if (twin && !twin.alpha) pic = between(twin)
    if (!pic) {
      // Letters and signs of a map occur in many places. Keep one with four samples for each
      // pixel, so that each place needs no more than their mean.
      const small =
        spot &&
        (spot.columns.to - spot.columns.from) * (spot.rows.to - spot.rows.from) <= 4096 &&
        fitOwn(m, 4, false)
      const plain = small ? `${size} times 4` : size
      if (small) pic = cache.get(plain)
      if (!pic) {
        const dict = pageColors(file, resources, obj.dict, !!obj.inline)
        if (noInk(file, resources, dict.get('ColorSpace'))) return
        const source = dict === obj.dict ? obj : { ...obj, dict }
        const [loaded, damage] = await file.damages(() =>
          loadPicture(file, source, resources, small || fit, room),
        )
        pic = { ...loaded, ...(damage.length && { damage }) }
        cache.set(plain, pic)
      }
      if (small) {
        pic = refit(pic, fit)
        room.take(pic.width * pic.height * 4)
      }
      finish(pic, fit)
      cache.set(key, pic)
    }
    return place(pic, m, spot)
  }
}
