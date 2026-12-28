import type { AbortOptions } from '../abort.ts'
import type { WordOptions } from '../pdf-pages/page-reader.ts'
import type { SheetPicture } from '../sheet/pairs.ts'
import type { Change, Remarks } from './judge.ts'
import type { Box } from './places.ts'

export type {
  PageToRead,
  PageWords,
  ReadWord,
  ReadWords,
  WordOptions,
} from '../pdf-pages/page-reader.ts'

/**
 * What happened to a picture. `same` also covers a copy that was saved again, made smaller, lost a
 * strip at an edge or became a little brighter. `other` is another picture under the same name.
 */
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

export const verdicts: readonly Verdict[] = [
  'same',
  'edited',
  'other',
  'moved',
  'mirrored',
  'turned',
  'new',
  'gone',
  'unclear',
]

/** The order for a reader: first what needs a look. Pictures that stayed the same are left out. */
export const important: readonly Verdict[] = [
  'edited',
  'other',
  'mirrored',
  'turned',
  'unclear',
  'gone',
  'new',
]

/** What was found out about a picture. */
export interface Found extends Remarks {
  readonly verdict: Verdict
  /** Why the answer is not certain, or what a person would say about it. */
  readonly reason?: string
  /** Both files have the same bytes. */
  readonly identical?: true
  /** Formats of the old and the new file, when they differ. */
  readonly formats?: readonly string[]
  /** Parts that changed, with the box in each picture. */
  readonly changes?: readonly Change[]
}

/** One picture of the old folder, of the new folder, or of both. */
export interface PictureChange extends Found {
  /** Name in the old version. Left out for a new picture. */
  readonly old?: string
  /** Name in the new version. Left out for a picture that is gone. */
  readonly new?: string
  /** The new picture is a copy of this picture of the old version. */
  readonly was?: string
  /** The new picture can be a copy of this picture of the old version, but that is not certain. */
  readonly like?: string
}

export interface ChangeProgress {
  readonly completed: number
  readonly total: number
  readonly file: string
}

export interface ChangeOptions extends WordOptions, AbortOptions {
  /** Draw the pairs that changed next to each other. */
  readonly sheet?: boolean
  /** Save each changed part from before and after. */
  readonly pictures?: boolean
  readonly onProgress?: (progress: ChangeProgress) => void
}

/** A changed part, or a whole picture, from one of the versions. */
export interface ChangedPart {
  /** A file name that says which picture, which change and which version. */
  readonly name: string
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png'
  readonly width: number
  readonly height: number
}

interface Report {
  /** The counts in one line. */
  readonly summary: string
  readonly counts: Readonly<Partial<Record<Verdict | 'failed', number>>>
  /** Files, pages or figures that could not be read. */
  readonly failed: readonly { readonly file: string; readonly message: string }[]
  readonly notes: string[]
  readonly parts?: readonly ChangedPart[]
  readonly sheet?: SheetPicture
}

export interface FolderChanges extends Report {
  readonly kind: 'pictures'
  /** Every picture, also the ones that are the same. */
  readonly pictures: readonly PictureChange[]
}

/** The place of a picture in a PDF file, in pixels of the page grid. */
export interface FigurePlace {
  readonly page: number
  readonly box: Box
}

/** One picture of a PDF file, or a page without stored words. All boxes count in the page grid. */
export interface FigureChange extends Found {
  /** The words that name the picture, or `page 3`. */
  readonly name: string
  readonly old?: FigurePlace
  readonly new?: FigurePlace
  /** The new picture stood here in the old file. */
  readonly was?: FigurePlace & { readonly name: string }
  /** The new picture can be this one of the old file, but that is not certain. */
  readonly like?: FigurePlace & { readonly name: string }
}

/** A place on a page, in pixels of the page grid. */
export interface TextPlace {
  readonly page: number
  readonly box: Box
  readonly text: string
  /** The reader of a scan is not sure about a word in it. */
  readonly unsure?: true
}

/** One change of the words. */
export interface WordChange {
  /**
   * `value`: a number changed. `words`: other words in a line. `new` and `gone`: lines or parts of
   * them. `running`: a line at the top or bottom of the pages, such as a date or a title. `cell`: the
   * same words in another cell of a table, below another heading or beside another name.
   */
  readonly kind: 'value' | 'words' | 'new' | 'gone' | 'running' | 'cell'
  readonly old?: TextPlace
  readonly new?: TextPlace
  /** What the value belongs to: the first cell of its row and the head of its column, or the words around it. */
  readonly near?: string
  /** The words that differ, when `old` and `new` are whole lines of an item. */
  readonly part?: { readonly old: string; readonly new: string }
  /** What the words of a `cell` belonged to before. */
  readonly was?: string
  /** This many places changed in the same way. The places are those of the first one. */
  readonly times?: number
  /** Number of lines, when it is more than one. */
  readonly lines?: number
}

/**
 * How many pictures with their own lines, such as the products of a catalog, changed or not. Each
 * item counts once. `both` has changed words and another picture.
 */
export type ItemCounts = Readonly<Partial<Record<ItemState, number>>>
export type ItemState = 'same' | 'moved' | 'words' | 'picture' | 'both' | 'new' | 'gone' | 'unclear'

export interface DocumentChanges extends Report {
  readonly kind: 'documents'
  /** Left out when the pictures have no lines that name them. */
  readonly items?: ItemCounts
  readonly pages: { readonly old: number; readonly new: number }
  readonly words: readonly WordChange[]
  /** Passages of the text that stand on another line or page and did not change. */
  readonly moved: number
  /** Every picture, also the ones that are the same. */
  readonly figures: readonly FigureChange[]
}

export type ChangeReport = FolderChanges | DocumentChanges
