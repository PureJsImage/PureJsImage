import { convert } from '../../../src/convert/index.ts'
import { type ConversionCase, isTiff, keepsValues } from './conversion-cases.ts'
import type { Converter } from './conversions.ts'

/**
 * Gray with opacity in 16 bits opens as two measurements. A picture shows one of them, so `convert`
 * asks which one.
 */
export const needsComponent = ({ type, channels, layout, output }: ConversionCase) =>
  type === 'uint16' && channels === 2 && isTiff(layout) && !keepsValues(output)

/** The public `convert`. */
export const convertConverter: Converter = {
  name: 'convert',
  takes: (item) => !needsComponent(item),
  known: ({ type, layout }) =>
    type === 'int64' && isTiff(layout)
      ? 'No reader opens a TIFF with whole numbers of 64 bits.'
      : undefined,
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
