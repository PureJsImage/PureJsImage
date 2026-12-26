import type { AbortOptions } from '../abort.ts'
import type { SheetPicture } from '../sheet/pairs.ts'
import type { Change, Remarks } from './judge.ts'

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

/** One picture of the old version, of the new version, or of both. */
export interface PictureChange extends Remarks {
  readonly verdict: Verdict
  /** Name in the old version. Left out for a new picture. */
  readonly old?: string
  /** Name in the new version. Left out for a picture that is gone. */
  readonly new?: string
  /** The new picture is a copy of this picture of the old version. */
  readonly was?: string
  /** Why the answer is not certain, or what a person would say about it. */
  readonly reason?: string
  /** Formats of the old and the new file, when they differ. */
  readonly formats?: readonly [string, string]
  /** Parts that changed, with the box in each picture. */
  readonly changes?: readonly Change[]
}

export interface ChangeProgress {
  readonly completed: number
  readonly total: number
  readonly file: string
}

export interface ChangeOptions extends AbortOptions {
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

export interface ChangeReport {
  /** The counts in one line. */
  readonly summary: string
  readonly counts: Readonly<Partial<Record<Verdict | 'failed', number>>>
  /** Every picture, also the ones that are the same. */
  readonly pictures: readonly PictureChange[]
  /** Files that could not be read. */
  readonly failed: readonly { readonly file: string; readonly message: string }[]
  readonly notes: string[]
  readonly parts?: readonly ChangedPart[]
  readonly sheet?: SheetPicture
}
