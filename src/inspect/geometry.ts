import type { CropOptions } from '../pipeline.ts'
import type { PhotoMetadata } from './discover.ts'

// Undo display reflections before transposing the crop into stored pixels.
export function photoGeometry(
  metadata: Pick<PhotoMetadata, 'width' | 'height' | 'orientation'>,
) {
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
