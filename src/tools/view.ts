import { pageInput } from '../inspect/drawn-page.ts'
import { inspectionInput } from '../inspect/source.ts'
import { type DrawnPage, isDrawnPage, splitPicture } from '../picture.ts'
import type { ImageInput } from '../source.ts'
import type { openView as Open } from '../view/browser.ts'
import { browserDisk } from '../view/browser-disk.ts'
import { type OpenViewOptions, openViewOf } from '../view/open-view.ts'
import { platformOf, type ToolsOptions, withParts } from './formats.ts'
import { viewParts } from './view-parts.ts'

/** `openView` with only these codecs and readers. */
export function createOpenView(formats: ToolsOptions = {}): typeof Open {
  const platform = platformOf(formats, 'createOpenView')
  return withParts<typeof Open>(async (input, options = {}) => {
    const { file, options: view } = splitPicture<DrawnPage | ImageInput | URL, OpenViewOptions>(
      input,
      options,
    )
    return openViewOf(
      {
        resolve: async (options) =>
          isDrawnPage(file) ? { input: pageInput(file), options } : inspectionInput(file, options),
        platform: async () => platform,
        disk: browserDisk,
      },
      view,
    )
  }, viewParts)
}
