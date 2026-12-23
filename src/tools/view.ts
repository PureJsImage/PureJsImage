import { inspectionInput } from '../inspect/source.ts'
import { splitPicture } from '../picture.ts'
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
    const { file, options: view } = splitPicture<ImageInput | URL, OpenViewOptions>(input, options)
    return openViewOf(
      {
        resolve: async (options) => inspectionInput(file, options),
        platform: async () => platform,
        disk: browserDisk,
      },
      view,
    )
  }, viewParts)
}
