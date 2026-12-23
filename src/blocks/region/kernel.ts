import type { Area } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { type Context, cut, type Step, sourceArea, stepKey, stepPoint, wholeArea } from '../step.ts'

/** The pixels of a step that touch a rectangle of full-resolution pixels. */
export function regionArea({ image, layout }: Step, { x, y, width, height }: Area): Area {
  const cover = sourceArea(layout, wholeArea(image))
  const right = cover.x + cover.width
  const bottom = cover.y + cover.height
  if (x < cover.x || y < cover.y || x + width > right || y + height > bottom)
    throw invalidInput(
      `The region is outside the image. Here x runs from ${cover.x} to ${right} and y from ${cover.y} to ${bottom}, in full-resolution pixels.`,
    )
  // After a resize, the first pixel can start between two pixels of the source. After a flip, the
  // rectangle starts at its other end.
  const [a, b] = stepPoint(layout, x, y)
  const [c, d] = stepPoint(layout, x + width, y + height)
  const left = Math.max(0, Math.floor(Math.min(a, c)))
  const top = Math.max(0, Math.floor(Math.min(b, d)))
  return {
    x: left,
    y: top,
    width: Math.min(image.width, Math.ceil(Math.max(a, c))) - left,
    height: Math.min(image.height, Math.ceil(Math.max(b, d))) - top,
  }
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const { x, y, width, height } = values
  const area = { x: Number(x), y: Number(y), width: Number(width), height: Number(height) }
  return cut(context, input, stepKey(input, context, values), regionArea(input, area))
}
