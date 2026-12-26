import { count } from '../blocks/shared/words.ts'
import type { Area } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { CropOptions } from '../pipeline.ts'

type Size = Pick<Area, 'width' | 'height'>

export const dimensions = ({ width, height }: Size) => `${count(width)} x ${count(height)} pixels`

/** A rectangle that a model read off a picture. It can have fractions or reach over the edge. */
export function partOf(region: Readonly<CropOptions>, { width, height }: Size): Area {
  const none = { x: Number.NaN, y: 0, width: 0, height: 0 }
  const {
    x,
    y,
    width: across,
    height: down,
  } = typeof region === 'object' && region !== null ? region : none
  if (![x, y, across, down].every(Number.isFinite) || across <= 0 || down <= 0)
    throw invalidInput('Zoom needs { x, y, width, height } in pixels of the file.')
  const left = Math.max(0, Math.floor(x))
  const top = Math.max(0, Math.floor(y))
  const right = Math.min(width, Math.ceil(x + across))
  const lower = Math.min(height, Math.ceil(y + down))
  if (right <= left || lower <= top)
    throw invalidInput(
      `This part lies outside the image, which has ${dimensions({ width, height })}. Zoom takes pixels of the file. Convert a position in a smaller picture first.`,
    )
  return { x: left, y: top, width: right - left, height: lower - top }
}
