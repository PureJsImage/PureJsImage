/** Left, top, width and height in pixels of the picture. */
export type Box = readonly [number, number, number, number]

export type Verdict =
  | 'same'
  | 'edited'
  | 'other'
  | 'moved'
  | 'mirrored'
  | 'turned'
  | 'new'
  | 'gone'
  | 'unclear'
  | 'failed'

/** What a picture of a folder pair has to be called. */
export interface TruePicture {
  readonly old?: string
  readonly new?: string
  /** The first one is right. The others are accepted too. `unclear` is counted on its own. */
  readonly verdict: readonly Verdict[]
  /** What the script did. */
  readonly made: string
  /** Where the picture of `new` was in the old folder, if it was there under another name. */
  readonly was?: string
  readonly box?: { readonly old: Box; readonly new: Box }
  /** The strongest change that is left in the finished file, from 0 to 255. */
  readonly visible?: number
}

export interface TrueFolder {
  readonly kind: 'folder'
  readonly name: string
  readonly pictures: readonly TruePicture[]
}

/** One change of the words of a PDF file. */
export interface TrueWords {
  readonly kind: 'value' | 'words' | 'line-new' | 'line-gone' | 'running'
  readonly old?: string
  readonly new?: string
  /** Words of the same row or line, to know which one it is. */
  readonly near?: string
  readonly made: string
}
export interface TrueFigure {
  /** Words of the caption in the old and in the new file. */
  readonly caption: string
  readonly verdict: readonly Verdict[]
  readonly was?: string
  readonly made: string
}
export interface TrueDocument {
  readonly kind: 'document'
  readonly name: string
  readonly by: readonly [string, string]
  readonly words: readonly TrueWords[]
  readonly figures: readonly TrueFigure[]
  /** Things that must not be reported as changes. */
  readonly made: readonly string[]
  /** Pages of the new file that have no stored words. */
  readonly scanned: boolean
}
export type Truth = TrueFolder | TrueDocument
