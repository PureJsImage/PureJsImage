import { createImageLibrary, type ImageSource } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const library = createImageLibrary([jpegCodec])
export async function run(source: ImageSource, signal: AbortSignal) {
  const image = await library.open(source, { signal })
  return image.resize({ width: 800 }).jpeg().toUint8Array({ signal })
}
