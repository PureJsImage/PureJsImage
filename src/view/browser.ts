import { type DrawnPage, type PictureInput, splitPicture } from '../picture.ts'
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
  return openViewOf(browserInput(file), view)
}
