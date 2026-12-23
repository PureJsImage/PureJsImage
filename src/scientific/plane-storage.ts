import type { CropOptions } from '../pipeline.ts'
import type { DecodeCounter } from '../raster.ts'
import type { ScientificDataset, ScientificPlaneStorage, ScientificStorage } from './dataset.ts'

export const storageCounter = (): DecodeCounter => ({ tiles: 0, starts: 0 })

/** Storage of a dataset that decodes every plane in tiles of one size, and its counter. */
export const oneTileShape = (
  width: number,
  height: number,
  forward = false,
): ScientificStorage & { readonly counts: DecodeCounter } => ({
  counts: storageCounter(),
  plane: async () => ({ tile: [width, height], forward }),
})

/** Stored tiles that an area touches. */
export const storedTiles = (
  [tileWidth, tileHeight]: ScientificPlaneStorage['tile'],
  { x, y, width, height }: Readonly<CropOptions>,
): number =>
  (Math.floor((x + width - 1) / tileWidth) - Math.floor(x / tileWidth) + 1) *
  (Math.floor((y + height - 1) / tileHeight) - Math.floor(y / tileHeight) + 1)

/** For a wrapper that shows the same planes, axes and levels as the dataset it reads. */
export const sameStorage = ({ storage }: ScientificDataset): Pick<ScientificDataset, 'storage'> =>
  storage ? { storage } : {}
