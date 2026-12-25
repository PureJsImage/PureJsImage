import type { InspectionOptions } from '../inspect/types.ts'
import type { PageFontOptions } from '../pdf-pages/font.ts'
import type { PictureAddress } from '../picture.ts'
import type { CropOptions } from '../pipeline.ts'
import type { SizeOptions } from '../view/model-sizes.ts'
import type { Point, PositionFormula } from '../view/positions.ts'

/** Which picture of a file to open, such as `{ page: 5 }`. It is a picture address without the file. */
export type PictureChoice = Omit<PictureAddress<unknown>, 'file'>

/**
 * What a part says about the answer.
 *
 * - `place`: the value itself, or the part that you chose.
 * - `label`: the cells that name the row of the value.
 * - `row`: the whole row, or the lines of a sentence.
 * - `heading`: a heading of the column of the value.
 * - `title`: the caption or title of the table.
 * - `context`: the group of rows that the value belongs to.
 */
export type CitedRole = 'place' | 'label' | 'row' | 'heading' | 'title' | 'context'

export interface CitedRegion extends CropOptions {
  readonly role: CitedRole
  /** The stored words inside, when the file has them. */
  readonly text?: string
  /** What the pixels looked like. Left out for a very large part. */
  readonly pixels?: CitedPixels
}

export interface CitedPixels {
  /** SHA-256 of the RGB bytes, row by row, on the grid of the citation. */
  readonly sha256: string
  /** 16 hexadecimal digits that stay nearly the same after a small change. */
  readonly fingerprint: string
}

/** Where an answer was read. Plain JSON, without a path and without a picture. */
export interface Citation {
  /** Version of this format. */
  readonly citation: 1
  readonly file: { readonly name?: string; readonly bytes: number; readonly sha256: string }
  readonly picture: PictureChoice
  /** The grid that `regions` count in. For a drawn page, the page at this width. Otherwise the pixels of the upright picture. */
  readonly size: { readonly width: number; readonly height: number }
  /** The parts that support the answer. The first one is the place itself. */
  readonly regions: readonly CitedRegion[]
  /** What was looked for, when words were given. */
  readonly find?: string
  /** Degrees clockwise that make sideways words upright. */
  readonly turn?: 90 | 180 | 270
  /** The measured values that became black and white. */
  readonly range?: readonly [black: number, white: number]
  /** What a reader must know, such as a replaced font or text from recognition. */
  readonly notes: readonly string[]
  readonly madeBy: string
}

/** The parts of a citation, below each other, for a model that looks at pictures. */
export interface CitedPicture {
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png' | 'image/jpeg'
  readonly width: number
  readonly height: number
  /** What the picture costs, by the rule of the model. This is an estimate. */
  readonly tokens: number
  /** Where the place itself is in this picture. */
  readonly place: CropOptions
  /** What the picture shows, as sentences. */
  readonly shows: string
  /** From a pixel `px`, `py` of this picture to a pixel of the grid. One entry for each part. */
  readonly position: readonly PositionFormula[]
  /** The pixel of the grid under a pixel of this picture. */
  toFile(x: number, y: number): Point
  /** The pixel of this picture that shows a pixel of the grid, or nothing when none does. */
  fromFile(x: number, y: number): Point | undefined
}

/** Options of both functions. */
export interface PictureOptions
  extends SizeOptions,
    Pick<InspectionOptions, 'name' | 'companions' | 'limits' | 'signal'> {
  /** Fonts for the picture when a PDF omits its own. The check of the pixels never uses them. */
  readonly fonts?: PageFontOptions['fonts']
  /** Chosen by the content when it is left out: PNG for text and drawings, JPEG for photos. */
  readonly format?: 'png' | 'jpeg'
}

export interface CiteOptions extends PictureOptions, PictureChoice {
  /** The part to cite, in pixels of the picture. For a PDF page, on the grid of `text --json`. */
  readonly region?: Readonly<CropOptions>
  /** A value or a few words to look for in the stored words of a PDF. */
  readonly find?: string
  /** Words that stand near the right place: in its row, in the headings above it or in the title. */
  readonly near?: string
}

export interface CiteAnswer {
  /** `yes` for one clear place, `unclear` when several fit or something is in doubt, `no` for none. */
  readonly found: 'yes' | 'unclear' | 'no'
  /** What was found, or why it is unclear or missing. */
  readonly reason: string
  /** The first citation, small enough for the budget. Omitted when nothing was found. */
  readonly picture?: CitedPicture
  /** What the whole page or picture would cost, for comparison. */
  readonly overviewTokens: number
  /** The best places, the best one first. At most 8. */
  readonly citations: readonly Citation[]
  /** Pages that have no stored words. The value can be in their picture. */
  readonly pagesWithoutWords: readonly number[]
  /** Pages whose words could not be read, for example because of a limit. `reason` says why. */
  readonly pagesNotRead: readonly number[]
}

export interface ReopenedCitation {
  /**
   * `yes`: the file, the pixels and all words of the citation are the same. `no`: the place says
   * something else or is gone. `unclear`: the file is another one, or a part of the citation cannot
   * be confirmed.
   */
  readonly same: 'yes' | 'no' | 'unclear'
  /** What was compared and what differs. */
  readonly reason: string
  /** Each comparison on its own. Left out when it could not be made. */
  readonly checks: {
    readonly file: boolean
    readonly words?: boolean
    readonly pixels?: boolean
    /** Whether the words that were looked for, the row and the headings belong together here. */
    readonly parts?: boolean
  }
  /** The parts as they are in this file, with the words that stand there now. */
  readonly regions: readonly (Pick<CitedRegion, 'role' | 'text'> & CropOptions)[]
  /** Omitted when this file has no such place. */
  readonly picture?: CitedPicture
  /** What the whole page or picture would cost, for comparison. */
  readonly overviewTokens: number
  /** Made again from this file. `reason` tells when the citation has others. */
  readonly notes: readonly string[]
}
