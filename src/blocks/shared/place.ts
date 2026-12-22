import type { Place } from '../../engine/types.ts'

/** A picture without a position on a map or a scale. Pixels are counted from its first corner. */
export const pixelPlace = (
  file: number,
  width: number,
  height: number,
  stepX = 1,
  stepY = 1,
): Place => ({ space: `pixels of file ${file}, ${width} x ${height}`, x: 0, y: 0, stepX, stepY })

/** True for a map position or a scale. */
export const hasPosition = ({ space }: Place) => !space.startsWith('pixels of file ')
const pictureSize = ({ space }: Place) => space.slice(space.indexOf(',') + 2)
/** Pictures of the same size count the same pixels. */
export const samePicture = (a: Place, b: Place) =>
  !hasPosition(a) && !hasPosition(b) && pictureSize(a) === pictureSize(b)
