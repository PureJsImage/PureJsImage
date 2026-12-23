import { browserFormats } from '../inspect/browser-formats.ts'
import { pageInput } from '../inspect/drawn-page.ts'
import { inspectionInput } from '../inspect/source.ts'
import { type DrawnPage, isDrawnPage, type PictureInput, splitPicture } from '../picture.ts'
import type { ImageInput } from '../source.ts'
import { browserDisk } from './browser-disk.ts'
import { type OpenView, type OpenViewOptions, openViewOf } from './open-view.ts'

export async function openView(
  input: PictureInput<DrawnPage | ImageInput | URL, OpenViewOptions>,
  options: OpenViewOptions = {},
): Promise<OpenView> {
  const { file, options: view } = splitPicture<DrawnPage | ImageInput | URL, OpenViewOptions>(
    input,
    options,
  )
  return openViewOf(
    {
      resolve: async (options) =>
        isDrawnPage(file) ? { input: pageInput(file), options } : inspectionInput(file, options),
      platform: async () => browserFormats,
      disk: browserDisk,
    },
    view,
  )
}
