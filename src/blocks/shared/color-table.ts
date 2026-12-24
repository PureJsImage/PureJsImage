import { arrays } from '../../engine/tile.ts'
import type { SampleType, Tile } from '../../engine/types.ts'
import type { Session } from '../../inspect/inspect.ts'
import { selectedDataset } from '../../inspect/selection.ts'
import { type ColorTable, sampleDisplay } from '../../scientific/sample-display.ts'
import { planeChoice, type SourceOptions } from '../source.ts'

/**
 * What to open for a picture. Programs read the positions in a color table, and a picture shows the
 * colors, unless the caller chose something else.
 */
export async function shownColors<T extends SourceOptions>(session: Session, options: T) {
  const { select, all } = planeChoice(options)
  const numbers = select.stored || options.component !== undefined
  if (select.kind || numbers || all.length) return options
  // Whoever opens the image next reports what is wrong with the choice.
  const dataset = await selectedDataset(session, select).catch(() => undefined)
  const table = dataset && sampleDisplay.get(dataset.descriptor)?.colorTable
  return table ? { ...options, kind: 'color' as const } : options
}

/** The colors that stored numbers stand for, as samples of a source. */
export const colorsOf = ({ first, colors }: ColorTable, stored: SampleType) =>
  ({
    type: 'uint8',
    components: (['red', 'green', 'blue'] as const).map((kind) => ({
      id: kind,
      kind,
      missing: [],
    })),
    // The numbers and their colors are in memory together.
    image: { scratch: arrays[stored].BYTES_PER_ELEMENT },
    cover: undefined,
    convert({ data: numbers, ...place }: Tile): Tile {
      const data = new Uint8Array(3 * numbers.length)
      const last = colors.length / 3 - 1
      for (let i = 0, to = 0; i < numbers.length; i++, to += 3) {
        const from = 3 * Math.max(0, Math.min(last, Number(numbers[i]) - first))
        data[to] = colors[from] ?? 0
        data[to + 1] = colors[from + 1] ?? 0
        data[to + 2] = colors[from + 2] ?? 0
      }
      return { ...place, channels: 3, stride: 3 * place.stride, data }
    },
  }) as const
