import type { CropOptions } from '../pipeline.ts'
import type { ScientificDataset, ScientificPlaneStorage } from './dataset.ts'

/** Counts that a reader raises while it decodes. */
export interface StorageCounter {
  tiles: number
  starts: number
}

export const storageCounter = (): StorageCounter => ({ tiles: 0, starts: 0 })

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
