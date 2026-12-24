import type { Canvas } from '../blocks/results/canvas.ts'
import type { ImageCodec } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import { createImageLibraryForPlatform } from '../image-core.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'

/** PNG as the entry has it, so that an app in one file carries no codec that nobody passed. */
export async function pngOf({ formats }: FormatPlatform): Promise<ImageCodec> {
  const codec = await formats.codec('png')
  if (!codec) throw invalidInput('"sheet" writes PNG. Pass pngCodec in "codecs".')
  return codec
}

/** The finished sheet as a file. */
export async function sheetPng(
  { data, width, height }: Canvas,
  codec: ImageCodec,
  platform: PreviewPlatform,
): Promise<Uint8Array> {
  const library = createImageLibraryForPlatform([codec], platform)
  const image = library.fromRaw(data, { width, height, format: 'rgb8', ownership: 'borrow' })
  return image.png().toBuffer({})
}
