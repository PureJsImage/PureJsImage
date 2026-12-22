import { arrays, copyTile } from '../../engine/tile.ts'
import type { EngineValue } from '../../engine/types.ts'
import type { PixelsResult } from '../engine.ts'
import { type Context, imageBytes, ownValue, type Step, sourceArea, wholeArea } from '../step.ts'

/** Every sample in one array, with the facts that give it a meaning. */
export function pixelsOf(context: Context, step: Step): EngineValue<PixelsResult> {
  const { image, components, layout } = step
  const { width, height, channels, type } = image
  return ownValue(context, {
    key: `${image.key}:pixels`,
    name: 'pixels',
    needs: [],
    image,
    block: 256,
    bytes: imageBytes(image),
    begin() {
      const data = new arrays[type](width * height * channels)
      const all = { x: 0, y: 0, width, height, channels, stride: width * channels, data }
      return {
        add: (tile) => copyTile(tile, all),
        finish: () => ({
          width,
          height,
          data,
          sampleType: type,
          components: components.map(({ id, unit, missing }) => ({
            id,
            ...(unit ? { unit } : {}),
            ...(missing.length ? { missing } : {}),
          })),
          axes: layout.axes,
          region: sourceArea(layout, wholeArea(image)),
        }),
      }
    },
  })
}
