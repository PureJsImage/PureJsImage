import { invalidInput } from '../errors.ts'
import type { CropOptions } from '../pipeline.ts'
import type { PhotoMetadata } from './discover.ts'

// Undo display reflections before transposing the crop into stored pixels.
export function photoGeometry(metadata: Pick<PhotoMetadata, 'width' | 'height' | 'orientation'>) {
  const { orientation = 1 } = metadata
  const swap = orientation >= 5 && orientation <= 8
  const width = swap ? metadata.height : metadata.width
  const height = swap ? metadata.width : metadata.height
  const flipX = [2, 3, 6, 7].includes(orientation)
  const flipY = [3, 4, 7, 8].includes(orientation)
  function stored(region: CropOptions) {
    const x = flipX ? width - region.x - region.width : region.x
    const y = flipY ? height - region.y - region.height : region.y
    return swap
      ? { x: y, y: x, width: region.height, height: region.width }
      : { x, y, width: region.width, height: region.height }
  }
  return { width, height, orientation, swap, flipX, flipY, stored }
}

export function checkedRegion(region: CropOptions | undefined) {
  if (region === undefined) return
  const { x, y, width, height } = region
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0
  )
    throw invalidInput('Use a nonnegative origin and positive integer width and height')
  return { x, y, width, height }
}

export const fixedPhotoAxes = () =>
  invalidInput(
    'This picture has fixed horizontal and vertical axes. Leave out "axes". Use "region" to crop it.',
  )
