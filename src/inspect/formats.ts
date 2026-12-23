import type { LoadStep } from '../blocks/kernels.ts'
import type { ImageCodec } from '../codec.ts'
import type { ScientificOpenContext } from '../scientific/reader.ts'
import type { Discovery, Opened } from './discover.ts'
import type { PreviewPlatform } from './preview.ts'

/** Find the codec or the reader of a file, and open the file with it. */
export type Discover = typeof import('./discover.ts').discover

/** A reader that knows its files by their first bytes, and opens them on its own. */
export interface FileOpener {
  readonly descriptor: NonNullable<Discovery['selected']>
  readonly recognizes: (header: Uint8Array) => boolean
  readonly openFile: (context: ScientificOpenContext, state: Discovery) => Promise<Opened>
}

/** The codecs and readers that an entry has. They load when they are needed. */
export interface Formats {
  codec(format: string): Promise<ImageCodec | undefined>
  discover(): Promise<Discover>
}

export interface FormatPlatform extends PreviewPlatform {
  readonly formats: Formats
  readonly steps: LoadStep
}
