import { enableCompression } from '../compression/portable.ts'
import { browserFormats } from '../inspect/browser-formats.ts'
import { pageInput } from '../inspect/drawn-page.ts'
import { inspectionInput } from '../inspect/source.ts'
import { type DrawnPage, isDrawnPage } from '../picture.ts'
import type { ImageInput } from '../source.ts'
import { browserDisk } from './browser-disk.ts'
import type { OpenInput } from './open-file.ts'

enableCompression()

/** What a view needs to open bytes, a File or a URL. */
export const browserInput = (input: DrawnPage | ImageInput | URL): Omit<OpenInput, 'select'> => ({
  resolve: async (options) =>
    isDrawnPage(input) ? { input: pageInput(input), options } : inspectionInput(input, options),
  platform: async () => browserFormats,
  disk: browserDisk,
})
