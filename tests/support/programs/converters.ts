import { createEntry } from '../../../src/blocks/entry.ts'
import { allCodecs } from '../../../src/codec-entries/all.ts'
import { createImageLibrary } from '../../../src/index.ts'
import { browserFormats } from '../../../src/inspect/browser-formats.ts'
import { inspectionInput } from '../../../src/inspect/source.ts'
import type { ImageInput } from '../../../src/source.ts'
import { isPhotoType, isTiff, keepsValues } from './conversion-cases.ts'
import type { Converter } from './conversions.ts'

/** The highest useful quality, because the matrix tests numbers and not compression. */
const quality = 95

/** `file()` of the engine in `src/blocks`. */
export const blocksConverter: Converter = {
  name: 'blocks',
  takes: () => true,
  known({ type, channels, layout, output }) {
    if (!isTiff(layout)) return
    if (type === 'uint8' && channels === 2 && keepsValues(output))
      return 'A photo in gray with alpha is written in color.'
    if (type === 'int64') return 'No reader opens a TIFF with whole numbers of 64 bits.'
    if (type !== 'uint16') return
    if (channels === 2 && !keepsValues(output)) return 'A gray TIFF with 16 bits loses its alpha.'
  },
  async convert({ input: { data, name }, open }, output) {
    if (!(data instanceof Uint8Array)) throw Error('The matrix makes files in memory')
    const { openImage } = createEntry<ImageInput>(inspectionInput, async () => browserFormats)
    const { bytes } = await openImage(data, { name, ...open }).file({
      format: output,
      ...(output === 'jpeg' || output === 'webp' || output === 'avif' ? { quality } : {}),
    })
    // convert adds what the choice of an image leaves out, so that is not compared here.
    return { bytes }
  },
}

const library = createImageLibrary(allCodecs)

/** The photo pipeline, for files that hold colors. Its TIFF output has 8 bits, so it is left out. */
export const photoConverter: Converter = {
  name: 'photo',
  takes: ({ type, channels, layout, extra, output }) =>
    (layout === 'png' || isTiff(layout)) &&
    isPhotoType(type) &&
    channels < 5 &&
    extra !== 'missing' &&
    !keepsValues(output),
  async convert({ input: { data } }, output) {
    if (!(data instanceof Uint8Array)) throw Error('The matrix makes files in memory')
    const image = (await library.open(data)).autoOrient()
    const encoded = {
      png: () => image.png(),
      jpeg: () => image.jpeg({ quality, background: '#ffffff' }),
      webp: () => image.webp({ quality }),
      avif: () => image.avif({ quality }),
      gif: () => image.gif(),
    }
    if (output === 'tiff' || output === 'cog' || output === 'npy') throw Error('Not a picture')
    return { bytes: await encoded[output]().toBuffer() }
  },
}
