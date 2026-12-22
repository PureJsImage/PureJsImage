import type { ImageCodec } from '../codec.ts'
import type { PreviewPlatform } from './preview.ts'

/** Find the codec or the reader of a file, and open the file with it. */
export type Discover = typeof import('./discover.ts').discover

/** The codecs and readers that an entry has. They load when they are needed. */
export interface Formats {
  codec(format: string): Promise<ImageCodec | undefined>
  discover(): Promise<Discover>
}

export interface FormatPlatform extends PreviewPlatform {
  readonly formats: Formats
}
