import { blankTile, copyTile, part } from '../../engine/tile.ts'
import type { EngineImage } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { type Context, ownImage, type Step } from '../step.ts'

/** Some of its rows can only be read from top to bottom. */
export const onlyDown = ({ forward, inputs }: EngineImage): boolean =>
  forward === true || inputs.some(onlyDown)

/** The same image with its last row first. */
export function reversed(context: Context, step: Step): Step {
  const { image, southFirst: _southFirst, ...rest } = step
  const { tile: _tile, forward: _forward, ahead: _ahead, scratch: _scratch, ...shape } = image
  const { height, place } = image
  return {
    ...rest,
    image: ownImage(context, {
      ...shape,
      key: `${image.key}/north up`,
      place: { ...place, y: place.y + height * place.stepY, stepY: -place.stepY },
      keep: false,
      inputs: [image],
      values: [],
      needs: (area) => ({ ...area, y: height - area.y - area.height }),
      compute(area, [tile]) {
        if (!tile) throw invalidInput('There are no rows to turn')
        const output = blankTile(image, area)
        for (let row = 0; row < area.height; row++) {
          const line = part(tile, { ...tile, y: tile.y + area.height - 1 - row, height: 1 })
          copyTile({ ...line, y: area.y + row }, output)
        }
        return output
      },
    }),
  }
}
