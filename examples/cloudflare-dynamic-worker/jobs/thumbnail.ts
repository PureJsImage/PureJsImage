import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

export { createImageLibrary, jpegCodec }

export async function run(file: Uint8Array) {
  const image = await createImageLibrary([jpegCodec]).open(file, {
    limits: { maxPixels: 25_000_000, maxDecodedBytes: 100_000_000 },
  })
  const bytes = await image.resize({ width: 800 }).jpeg().toUint8Array()
  return { answer: 'image/jpeg', pictures: [bytes] }
}
