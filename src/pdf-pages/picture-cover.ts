import type { Matrix } from '../readers/pdf/pages.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import { type Clip, extent } from './scan.ts'
import type { Word } from './words.ts'

const side = 64
/** A page of thin strips has a few thousand pictures. */
const mostPictures = 20_000
/** The pictures cover more than half of the page. */
const leastCover = 0.5
/** A page of text covers a third of the paper, and a line that a court adds to a scan covers 1%. */
const mostStored = 0.15
const mostWords = 3000

/** Before anybody looked at the picture. It can also be a photo. */
export const pictureNote =
  'A picture covers most of this page. Words in it are not here. A function in "words" can read them.'
/** The picture has rows of letters. */
export const unreadNote =
  'Only the stored words are here. The picture on this page has more, which a function in "words" can read.'

/** The part of a page that its pictures cover, in a coarse grid. Pictures on each other count once. */
export class PictureCover {
  private readonly region: Area
  private readonly cells = new Uint8Array(side * side)
  private count = 0
  private covered = 0
  constructor(region: Area) {
    this.region = region
  }
  add([a, b, c, d, e, f]: Matrix, clip: Clip | undefined) {
    if (this.covered === this.cells.length || ++this.count > mostPictures) return
    const { x, y, width, height } = this.region
    const seen = extent(clip)
    const cell = (at: number) => Math.min(side, Math.max(0, Math.round(at * side)))
    const left = cell((Math.max(seen.left, e + Math.min(0, a) + Math.min(0, c)) - x) / width)
    const right = cell((Math.min(seen.right, e + Math.max(0, a) + Math.max(0, c)) - x) / width)
    const top = cell((Math.max(seen.top, f + Math.min(0, b) + Math.min(0, d)) - y) / height)
    const bottom = cell((Math.min(seen.bottom, f + Math.max(0, b) + Math.max(0, d)) - y) / height)
    for (let row = top; row < bottom; row++)
      for (let i = row * side + left; i < row * side + right; i++)
        if (!this.cells[i]) {
          this.cells[i] = 1
          this.covered++
        }
  }
  /** Whether the pictures leave little of the page to these words. */
  hasMost(lines: readonly (readonly Word[])[]) {
    if (this.covered < leastCover * this.cells.length) return false
    let area = 0,
      count = 0
    for (const line of lines)
      for (const [, , , width, height] of line) {
        area += width * height
        count++
      }
    return count <= mostWords && area <= mostStored * this.region.width * this.region.height
  }
}
