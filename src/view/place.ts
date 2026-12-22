import { type Step, sourceArea, wholeArea } from '../blocks/step.ts'
import type { CropOptions } from '../pipeline.ts'

/** Where a picture lies in the source. A table counts its positions in the source as well. */
export interface PicturePlace {
  /** What the picture covers, in full-resolution pixels of the source. */
  readonly area: Readonly<CropOptions>
  /** The columns of the picture run against those of the source. */
  readonly flipX?: true
  /** The rows run against those of the source, as in a map that is stored from south to north. */
  readonly flipY?: true
  /** After a quarter turn, a row of the picture is a column of the source. */
  readonly swapped?: true
}

export function placeOf({ layout, image }: Step): PicturePlace {
  const { scaleX, scaleY, swapped } = layout
  return {
    area: Object.freeze(sourceArea(layout, wholeArea(image))),
    ...(scaleX < 0 ? { flipX: true } : {}),
    ...(scaleY < 0 ? { flipY: true } : {}),
    ...(swapped ? { swapped: true } : {}),
  }
}
