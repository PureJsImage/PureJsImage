import { blankTile } from '../engine/tile.ts'
import { invalidInput } from '../errors.ts'
import type { Inside } from './definitions.ts'
import { sourceImage } from './source.ts'
import type { Range, Step } from './step.ts'

const kinds = ['red', 'green', 'blue', 'alpha'] as const

/** One color image from the planes of an axis, such as the last one of a NumPy array. */
export function colorOfPlanes(planes: readonly Step[], axis: string, inside?: Inside): Step {
  const [first] = planes
  const { length } = planes
  if (!first || length < 3 || length > 4)
    throw invalidInput(
      `Colors need 3 or 4 positions along "${axis}", and it has ${length}. Leave out "kind" to use project.`,
    )
  const { image, components, ...rest } = first
  const [component] = components
  if (!component || components.length > 1)
    throw invalidInput('This image has several values per pixel already. Leave out "kind".')
  const { width, height, place, type, missing } = image
  const white = type === 'uint8' ? 255 : type === 'uint16' ? 65535 : undefined
  return {
    ...rest,
    components: kinds
      .slice(0, length)
      .map((kind) => ({ ...component, id: kind, name: kind, kind })),
    ...(white ? { ranges: planes.map((): Range => [0, white]) } : {}),
    image: sourceImage(
      {
        key: `colors of ${planes.map(({ image }) => image.key).join(' ')}`,
        width,
        height,
        place,
        channels: length,
        type,
        kind: 'color',
        ...(missing ? { missing } : {}),
        keep: true,
        inputs: planes.map((plane) => plane.image),
        values: [],
        needs: (area) => area,
        compute(area, tiles) {
          const output = blankTile({ channels: length, type }, area)
          const data: { [index: number]: number | bigint } = output.data
          for (let c = 0; c < length; c++) {
            const tile = tiles[c]
            if (!tile) continue
            for (let y = 0, to = c; y < area.height; y++)
              for (let x = 0, from = y * tile.stride; x < area.width; x++, from++, to += length)
                data[to] = tile.data[from] ?? 0
          }
          return output
        },
      },
      inside,
    ),
  }
}
