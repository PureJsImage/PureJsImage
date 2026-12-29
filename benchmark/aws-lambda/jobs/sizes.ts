import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { variants } from 'purejsimage/variants'

/** Three sizes from one read of the photo. */
export async function run(photo: Uint8Array) {
  const image = (await createImageLibrary([jpegCodec]).open(photo)).autoOrient()
  const files = await variants(image, {
    large: { width: 1600, format: 'jpeg' },
    medium: { width: 800, format: 'jpeg' },
    small: { width: 320, format: 'jpeg' },
  })
  return { answer: 'three sizes', pictures: [files.large, files.medium, files.small] }
}
