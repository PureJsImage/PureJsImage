import type { Area } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { type Context, cut, type Step, sourceArea, stepKey, wholeArea } from '../step.ts'

/** The pixels of a step that touch a rectangle of full-resolution pixels. */
export function regionArea({ image, layout }: Step, { x, y, width, height }: Area): Area {
  const cover = sourceArea(layout, wholeArea(image))
  const right = cover.x + cover.width
  const bottom = cover.y + cover.height
  if (x < cover.x || y < cover.y || x + width > right || y + height > bottom)
    throw invalidInput(
      `The region is outside the image. Here x runs from ${cover.x} to ${right} and y from ${cover.y} to ${bottom}, in full-resolution pixels.`,
    )
  // A smaller copy of a region can start in the middle of a pixel of the whole image.
  const left = Math.max(0, Math.floor(x / layout.scaleX - layout.x))
  const top = Math.max(0, Math.floor(y / layout.scaleY - layout.y))
  return {
    x: left,
    y: top,
    width: Math.min(image.width, Math.ceil((x + width) / layout.scaleX - layout.x)) - left,
    height: Math.min(image.height, Math.ceil((y + height) / layout.scaleY - layout.y)) - top,
  }
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const { x, y, width, height } = values
  const area = { x: Number(x), y: Number(y), width: Number(width), height: Number(height) }
  return cut(context, input, stepKey(input, context, values), regionArea(input, area))
}
