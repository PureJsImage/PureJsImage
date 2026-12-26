import type { AbortOptions } from '../abort.ts'
import type { Gray } from '../locate/features.ts'

import type { PictureAddress } from '../picture.ts'
import type { CropOptions } from '../pipeline.ts'
import type { SheetPicture } from '../sheet/pairs.ts'
export type Address = PictureAddress<string>
export interface CopyOptions extends AbortOptions {
  /** Pages, figures, layers and frames to read from one file, from 1 to 65536. Defaults to 4096. */
  maxEntriesPerFile?: number
  /** Only with `of`. Candidates to check, from 1 to 1024. Without it, a search can stop early. */
  maxChecks?: number
  /**
   * Also draw a PNG. With `of` it shows the picture, each place where it occurs, turned and scaled
   * to match, and the difference, for the first 20 places. Without it, it shows the groups.
   */
  sheet?: boolean
  onProgress?: (event: {
    phase: 'read' | 'index' | 'search' | 'verify'
    file: string
    completed: number
    total: number
    /** Pictures visited in the current file, including those from a previous run. */
    entries?: number
    /** A different process is updating this index. */
    waiting?: true
    /** PDF page number, from 1. */
    page?: number
  }) => void
}
export const entryLimit = (options: CopyOptions) => options.maxEntriesPerFile ?? 4096

export interface CopyFile<T = string> {
  /** Opens this picture in `openImage`, `openView`, `convert` and the other calls. */
  picture: PictureAddress<T>
  /** The decoder read a smaller picture. Exact pixels were not compared. */
  reduced?: boolean
  /** Name of the entry in `links` and `groups`, such as `paper.pdf#dataset=0`. Not a path to open. */
  name: string
  /** The page of a PDF that shows this picture, from 1. */
  page?: number
  /** Where a figure shows on its page. Pass `page` and `region` to `cite`. */
  region?: CropOptions
  /** Pixels of the displayed picture. */
  width: number
  height: number
  format: string
  /** Size of the file that holds the picture. */
  byteLength: number
  /** Estimate from 1 to 100. */
  jpegQuality?: number
  /** Original, digitized or modified time, the first that the file has. */
  exifDate?: string
  /** The time the photo was taken. */
  originalDate?: string
  /** Image number that the camera wrote. Not a frame of the file. */
  imageNumber?: number
  /** What was not read or compared. */
  note?: string
}
export interface CopyLink {
  /** Name of an entry in `files`. */
  from: string
  to: string
  /** What found the pair. */
  foundBy: 'bytes' | 'pixels' | 'hash' | 'locate'
  /** How `from` relates to `to`. `inside` means that `from` is a part of `to`. */
  kind:
    | 'identical'
    | 'equal-pixels'
    | 'resized'
    | 'reencoded'
    | 'turned'
    | 'mirrored'
    | 'inside'
    | 'shared'
    | 'variant'
    | 'edited'
    | 'separate-shot'
  /**
   * Why the pair is a `separate-shot`, why a copy could also be another photo, or that `from` fits
   * at several places in `to`. The link has one of them.
   */
  reason?: string
  /** Corners of `from` in pixels of `to`, from the top left of `from`. They can lie outside `to`. */
  corners: { x: number; y: number }[]
  /** Pixels of `to` for one pixel of `from`. */
  scale: number
  /** Degrees clockwise, after the reflection. */
  turn: number
  /** Reflected left to right. */
  mirrored: boolean
  /** Dark and light are exchanged. */
  inverted: boolean
  /** Fraction of the compared blocks with detail that agree, from 0 to 1. */
  same: number
  /** Fraction of the area of `from` with matching detail, from 0 to 1. */
  share: number
}
/** A place of the picture in `of`. The picture in `of` is `from`, and `picture` is `to`. */
export interface Place<T = string> extends Omit<CopyLink, 'from' | 'to' | 'kind'> {
  /** As in a link, or `contains` when `picture` is a part of the picture in `of`. */
  kind: CopyLink['kind'] | 'contains'
  picture: PictureAddress<T>
  /** The page of a PDF that shows `picture`, from 1. */
  page?: number
  /** Where all of `picture` shows on its page, if it is a figure. Pass `page` and `region` to `cite`. */
  region?: CropOptions
  /** Whole pixels of `picture` around the corners, cut at its edges. */
  box: { x: number; y: number; width: number; height: number }
}
export interface CopyReport<T = string> {
  /** Where the picture in `of` occurs, closest agreement first. Empty without `of`. */
  places: Place<T>[]
  files: CopyFile<T>[]
  /**
   * Pictures joined by copy links. Empty with `of`. `names` has the names of the pictures in the
   * same order, and the first one is also the `name` of the group.
   */
  groups: { name: string; pictures: PictureAddress<T>[]; names: string[]; links: CopyLink[] }[]
  links: CopyLink[]
  /**
   * Files that could not be read, and pictures in a file that could not. `name` is the picture, such
   * as `paper.pdf#dataset=3`. The search went on without them.
   */
  failed: { file: string; name?: string; message: string }[]
  /**
   * Files with more pictures than the first `read`. Raise `maxEntriesPerFile` to read them all.
   */
  truncated: { file: string; read: number }[]
  /** Possible places that were not checked. Raise `maxChecks` to check them. 0 without `of`. */
  unchecked: number
  /** What else can explain a missing copy, and what to set to search further. */
  notes: string[]
  /** With `sheet: true`, when a place or a group was found. */
  sheet?: SheetPicture
  /** Files whose facts came from the index, with those that could not be read the last time either. */
  reused: number
}
export interface Entry {
  facts: CopyFile
  stamp: string
  members: (readonly [string, string])[]
  digest: string
  pixels: string
  hash: string
  view?: () => Promise<Gray>
  gray: Gray & { detail?: Uint8Array }
}
