import { nodeFormats } from '../inspect/node-formats.ts'
import { localInput } from '../inspect/node-input.ts'
import type { ImageInput } from '../node-source.ts'
import { type PictureInput, splitPicture } from '../picture.ts'
import { nodeDisk } from './node-disk.ts'
import type { OpenInput } from './open-file.ts'
import { type OpenView, type OpenViewOptions, openViewOf } from './open-view.ts'

/** What a view needs to open a local file, a Zarr root, a URL or bytes. */
export const nodeInput = (input: ImageInput | URL): Omit<OpenInput, 'select'> => ({
  resolve: (options) => localInput(input, options),
  platform: async () => nodeFormats,
  disk: nodeDisk,
})

export async function openView(
  input: PictureInput<ImageInput | URL, OpenViewOptions>,
  options: OpenViewOptions = {},
): Promise<OpenView> {
  const { file, options: view } = splitPicture<ImageInput | URL, OpenViewOptions>(input, options)
  return openViewOf(nodeInput(file), view)
}
