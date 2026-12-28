import { ImageError } from '../errors.ts'
import { type DrawnPage, isDrawnPage, type PictureInput, splitPicture } from '../picture.ts'
import type { ImageInput } from '../source.ts'
import { browserInput } from './browser-input.ts'
import { type OpenView, type OpenViewOptions, openViewOf } from './open-view.ts'

export async function openView(
  input: PictureInput<DrawnPage | ImageInput | URL, OpenViewOptions>,
  options: OpenViewOptions = {},
): Promise<OpenView> {
  const { file, options: view } = splitPicture<DrawnPage | ImageInput | URL, OpenViewOptions>(
    input,
    options,
  )
  for (const missing of ['AbortController', 'AbortSignal', 'TextDecoder']) {
    if (missing === 'TextDecoder' && isDrawnPage(file)) continue
    if (typeof Reflect.get(globalThis, missing) !== 'function')
      throw new ImageError('UNSUPPORTED_OPERATION', `Provide ${missing} to open a view.`, {
        details: { missing },
      })
  }
  return openViewOf(browserInput(file), view)
}
