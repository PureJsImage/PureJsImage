import type { Matrix } from '../locate/fit.ts'

export interface Area {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export type Size = Pick<Area, 'width' | 'height'>

/** One row of a sheet: a place in one picture, and the same place in another one. */
export interface Place {
  /** A line above the row, such as a file name. */
  readonly title?: string
  /** The number, and where it is in both pictures. */
  readonly label: string
  /** The place, in pixels of the first picture. */
  readonly box: Area
  /** Show the surroundings and draw a frame. Without it, only the box itself is shown. */
  readonly framed: boolean
  /** Not a finding. The frame gets another color. */
  readonly rejected?: boolean
  /** Leads from the first picture to the second one. */
  readonly matrix: Matrix
  /** The two pictures were not matched, so there is no difference to show. */
  readonly apart?: boolean
  /** Pixels of the sharper picture for one pixel of the first one. */
  readonly finest: number
  /** The last row of the pictures is at the top. */
  readonly flipped?: boolean
}

/** A place, and where it is drawn. */
export interface Row extends Place {
  /** What is shown, in pixels of the first picture. It can reach over the edge. */
  readonly view: Area
  /** Pixels of the sheet for one pixel of the first picture. */
  readonly zoom: number
  /** The corner of the row. */
  readonly x: number
  readonly y: number
}

export interface Arrangement extends Size {
  readonly rows: readonly Row[]
  /** Lines at the top. */
  readonly header: readonly string[]
  /** The size of each of the three pictures. */
  readonly panel: Size
  /** From one picture of a row to the next one. */
  readonly stepX: number
  readonly stepY: number
  readonly titled: boolean
}

/** A part of a picture, made smaller if needed. Three bytes for each pixel. */
export interface Patch extends Size {
  readonly data: Uint8Array
  /** Where it starts in the picture. */
  readonly x: number
  readonly y: number
  /** Pixels of the picture for one pixel here. */
  readonly stepX: number
  readonly stepY: number
}
