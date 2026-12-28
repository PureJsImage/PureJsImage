import { jpegCodec } from '../../src/codecs/jpeg.ts'
import { createNodeImageLibrary } from '../../src/node-image.ts'

export async function damagedJpeg() {
  const width = 48,
    height = 64
  const data = Uint8Array.from(
    { length: width * height * 3 },
    (_, i) => (i * 37 + (i >> 7) * 11) & 255,
  )
  const bytes = await createNodeImageLibrary([jpegCodec])
    .fromRaw(data, { width, height, format: 'rgb8' })
    .jpeg({ chromaSubsampling: '444', restartInterval: 6 })
    .toBuffer()
  const index = bytes.indexOf(Buffer.from([255, 210]))
  if (index < 0) throw Error('Missing restart marker')
  bytes[index + 1] = 217
  return bytes
}
