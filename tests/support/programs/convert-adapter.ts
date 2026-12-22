import sharp from 'sharp'
import { run } from '../../../src/blocks/node.ts'
import { convert } from '../../../src/convert/index.ts'
import { keepsValues } from './conversion-cases.ts'
import type { Converter } from './conversions.ts'

async function checkReplay(original: Uint8Array, again: Uint8Array, values: boolean) {
  if (Buffer.compare(original, again) === 0) return
  if (values) throw Error('The saved conversion changed the data file')
  const decode = async (bytes: Uint8Array) => {
    const image = sharp(bytes, { animated: true })
    const { format, width, height, pages = 1, depth } = await image.metadata()
    const deep = depth === 'ushort'
    const pixels = await image
      .toColourspace(deep ? 'rgb16' : 'srgb')
      .ensureAlpha()
      .raw({ depth: deep ? 'ushort' : 'uchar' })
      .toBuffer()
    return { shape: [format, width, height, pages, depth].join(), pixels }
  }
  const first = await decode(original)
  const second = await decode(again)
  if (first.shape !== second.shape || !first.pixels.equals(second.pixels))
    throw Error('The saved conversion changed the format, frames or pixels')
}

/** The public `convert`. */
export const convertConverter: Converter = {
  name: 'convert',
  takes: () => true,
  async convert({ input: { data, name }, open, photo, item }, output) {
    if (!(data instanceof Uint8Array)) throw Error('The matrix makes files in memory')
    const lossy = output === 'jpeg' || output === 'webp' || output === 'avif'
    // Five channels are measurements, and `convert` wants to know which one.
    const chosen = item.channels === 5 ? { component: 0 } : {}
    // Gray with 16 bits is measured data for `convert`, also in a PNG. The matrix compares such a
    // PNG over the full range of its samples.
    const deepGray = photo && item.type === 'uint16' && item.channels < 3
    const range = deepGray ? ([0, 65535] as const) : photo ? undefined : 'auto'
    const { bytes, changes, recipe, program } = await convert(
      data,
      {
        ...open,
        ...chosen,
        format: output,
        ...(lossy ? { quality: 95 } : {}),
        ...(range === undefined || keepsValues(output) ? {} : { range }),
      },
      { name },
    )
    const repeated = await convert(data, recipe, { name })
    await checkReplay(bytes, repeated.bytes, keepsValues(output))
    if (!program) throw Error('Missing program for a single encoded picture')
    const { picture } = await run(data, program, { name }).results()
    if (!picture?.bytes) throw Error('Missing picture on program replay')
    await checkReplay(bytes, picture.bytes, keepsValues(output))
    const shown = recipe.range
    return {
      bytes,
      ...chosen,
      changes: changes.map(({ code }) => code),
      ...(Array.isArray(shown) ? { range: [Number(shown[0]), Number(shown[1])] as const } : {}),
    }
  },
}
