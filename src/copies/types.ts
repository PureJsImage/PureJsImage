import type { AbortOptions } from '../abort.ts'
import type { Gray } from '../locate/features.ts'

import type { PictureAddress } from '../picture.ts'
export type Address = PictureAddress<string>
export interface CopyOptions extends AbortOptions {
  maxEntriesPerFile?: number
  maxChecks?: number
  onProgress?: (event: {
    phase: 'read' | 'index' | 'search' | 'verify'
    file: string
    completed: number
    total: number
  }) => void
}
export interface CopyFile<T = string> {
  picture: PictureAddress<T>
  reduced?: boolean
  file: string
  width: number
  height: number
  format: string
  bytes: number
  jpegQuality?: number
  exifDate?: string
  originalDate?: string
  frameNumber?: number
  note?: string
}
export interface CopyLink {
  from: string
  to: string
  step: 'bytes' | 'pixels' | 'hash' | 'locate'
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
  reason?: string
  corners: { x: number; y: number }[]
  scale: number
  turn: number
  mirrored: boolean
  inverted: boolean
  same: number
  share: number
}
export interface Place<T = string> extends Omit<CopyLink, 'from' | 'to'> {
  picture: PictureAddress<T>
  box: { x: number; y: number; width: number; height: number }
}
export interface CopyReport<T = string> {
  places: Place<T>[]
  files: CopyFile<T>[]
  groups: { name: string; pictures: PictureAddress<T>[]; files: string[]; links: CopyLink[] }[]
  links: CopyLink[]
  failed: { file: string; message: string }[]
  notes: string[]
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
  gray: Gray & { detail?: Uint8Array }
}
