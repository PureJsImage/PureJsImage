import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { resize } from './resize.ts'

const library = createImageLibrary([pngCodec, jpegCodec])

export async function run(input: Uint8Array) {
  const bytes = await resize(library, input, { resizeWidth: 1024, output: 'jpeg' })
  return { answer: 'image/jpeg', pictures: [bytes] }
}
