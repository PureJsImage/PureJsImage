import { convert } from '../../../src/convert/index.ts'
import { keepsValues } from './conversion-cases.ts'
import type { Converter } from './conversions.ts'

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
    const { bytes, changes, recipe } = await convert(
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
    const shown = recipe.range
    return {
      bytes,
      ...chosen,
      changes: changes.map(({ code }) => code),
      ...(Array.isArray(shown) ? { range: [Number(shown[0]), Number(shown[1])] as const } : {}),
    }
  },
}
