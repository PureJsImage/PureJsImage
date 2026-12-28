import type { ImageLibrary } from 'purejsimage'

export async function resize(
  library: ImageLibrary,
  input: Uint8Array,
  workflow: { resizeWidth: number; output: 'jpeg' | 'png' | 'webp' },
) {
  const image = (await library.open(input)).resize({
    width: workflow.resizeWidth,
    withoutEnlargement: true,
  })
  switch (workflow.output) {
    case 'jpeg':
      return image.encode('jpeg', { quality: 80, background: '#ffffff' }).toBuffer()
    case 'png':
      return image.encode('png', { compressionLevel: 6 }).toBuffer()
    case 'webp':
      return image.encode('webp', { quality: 80 }).toBuffer()
  }
}
