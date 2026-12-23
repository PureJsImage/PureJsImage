import { browserFormats } from '../inspect/browser-formats.ts'
import { inspectionInput } from '../inspect/source.ts'
import type { ImageInput } from '../source.ts'
import { browserDisk } from './browser-disk.ts'
import { type OpenView, type OpenViewOptions, openViewOf } from './open-view.ts'

export const openView = (input: ImageInput | URL, options?: OpenViewOptions): Promise<OpenView> =>
  openViewOf(
    {
      resolve: async (options) => inspectionInput(input, options),
      platform: async () => browserFormats,
      disk: browserDisk,
    },
    options,
  )
