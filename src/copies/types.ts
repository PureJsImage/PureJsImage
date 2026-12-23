import type { AbortOptions } from '../abort.ts'
import type { Gray } from '../locate/features.ts'

export interface CopyOptions extends AbortOptions {
  onProgress?: (event: {
    phase: 'read' | 'index' | 'search' | 'verify'
    file: string
    completed: number
    total: number
  }) => void
}
export interface CopyFile {
  file: string
  width: number
  height: number
  format: string
  bytes: number
  jpegQuality?: number
  exifDate?: string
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
  corners: { x: number; y: number }[]
  scale: number
  turn: number
  mirrored: boolean
  inverted: boolean
  same: number
  share: number
}
export interface CopyReport {
  files: CopyFile[]
  groups: { name: string; files: string[]; links: CopyLink[] }[]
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
  gray: Gray
}
