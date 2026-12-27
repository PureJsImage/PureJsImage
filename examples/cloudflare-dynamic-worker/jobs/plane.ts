import { createImageLibrary } from 'purejsimage/browser'
import { tiffCodec } from 'purejsimage/codecs/tiff'

export { createImageLibrary, tiffCodec }

export async function run(file: Uint8Array) {
  const image = await createImageLibrary([tiffCodec]).open(file, {
    frame: 1,
    limits: { maxPixels: 8_000_000, maxDecodedBytes: 32_000_000 },
  })
  const { data, width, height } = await image.toRaw({ format: 'rgba8' })
  let sum = 0
  for (let i = 0; i < data.length; i += 4) sum += data[i] ?? 0
  return { answer: { width, height, sum }, pictures: [] }
}
