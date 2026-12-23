import type { AbortOptions } from '../abort.ts'
import type { Gray } from '../locate/features.ts'

export interface Address {
  file: string
  dataset?: number
  page?: number
  frame?: number
}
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
export interface CopyFile {
  picture: Address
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
export interface Place extends Omit<CopyLink, 'from' | 'to'> {
  picture: Address
  box: { x: number; y: number; width: number; height: number }
}
export interface CopyReport {
  places: Place[]
  files: CopyFile[]
  groups: { name: string; pictures: Address[]; files: string[]; links: CopyLink[] }[]
  links: CopyLink[]
  failed: { file: string; message: string }[]
  notes: string[]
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
