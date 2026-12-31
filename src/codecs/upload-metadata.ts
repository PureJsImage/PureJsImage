import type { SourceDescription, SourcePicture } from '../convert/types.ts'
import type { ImageSource } from '../source.ts'
import { ascii } from './helpers.ts'
import { inspectIccProfile, profileChangesColors } from './icc.ts'
import { convertsNclx } from './nclx-changes.ts'

export const maxEntries = 65_536
export const maxMetadata = 16 * 1024 * 1024

export function checkTable(ok: unknown): asserts ok {
  if (!ok) throw new Error('Incomplete image header')
}

export const view = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.length)

/** Optional reads have a separate ceiling. Never let a broken table spend the pixel budget. */
export function boundedHeaders(source: ImageSource): ImageSource {
  let reads = maxEntries
  let remaining = maxMetadata
  return {
    size: source.size,
    read(offset, length, options) {
      checkTable(--reads >= 0 && length >= 0 && offset >= 0 && offset + length <= source.size)
      remaining -= length
      checkTable(remaining >= 0)
      return source.read(offset, length, options)
    },
  }
}

type Color = NonNullable<SourceDescription['color']>
export class Inventory {
  readonly pictures: SourcePicture[] = []
  readonly parts = new Set<NonNullable<SourceDescription['parts']>[number]>()
  readonly metadata = new Set<SourceDescription['metadata'][number]>()
  readonly unchecked = new Set<string>()
  readonly delays: number[] = []
  more = 0
  pages = 0
  layers = 0
  model: Color['model']
  profile: string | undefined
  /** The reader turns the colors of the file into sRGB. A name cannot tell that. */
  converted = false
  hdr: Color['hdr']
  bits: number | undefined
  mime: string | undefined
  main: SourcePicture

  constructor(width: number, height: number) {
    this.main = { role: 'main', width, height }
  }

  add(picture: SourcePicture) {
    if (picture.role === 'main') this.main = picture
    else if (this.pictures.length < 63) this.pictures.push(picture)
    else this.more++
    if (picture.role === 'gain-map') this.hdr ??= 'gain-map'
  }

  /** Some readers use a profile only when it is `matching` a gray or color picture. */
  icc(bytes: Uint8Array, used: boolean | 'matching' = true) {
    this.metadata.add('icc')
    try {
      const name = inspectIccProfile(bytes).description
      if (name) this.profile = name
      const gray = this.model === 'gray'
      if (used === 'matching' ? gray === (ascii(bytes, 16, 4) === 'GRAY') : used)
        this.converted ||= profileChangesColors(bytes, gray)
    } catch {
      this.unchecked.add('ICC profile')
    }
  }

  color(primaries: number, transfer: number, format = '') {
    const gamut =
      primaries === 12
        ? 'Display P3'
        : primaries === 9
          ? 'BT.2020'
          : primaries === 1
            ? 'BT.709'
            : undefined
    this.converted = convertsNclx(format, primaries, transfer)
    if (transfer === 16 || transfer === 18) {
      this.converted = !!gamut
      this.hdr = transfer === 16 ? 'pq' : 'hlg'
      if (gamut) this.profile = `${gamut} ${this.hdr.toUpperCase()}`
    } else if (gamut) {
      if (transfer === 13) this.profile = primaries === 1 ? 'sRGB' : gamut
      else if (transfer === 8) this.profile = primaries === 1 ? 'Linear sRGB' : `Linear ${gamut}`
      else if (transfer === 1 || transfer === 14 || transfer === 15) this.profile = gamut
    }
  }
}
