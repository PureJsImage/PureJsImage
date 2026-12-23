import type { CropOptions } from '../../src/pipeline.ts'
import { rasterSampleBytes } from '../../src/raster.ts'
import {
  normalizeScientificPlaneReadRequest,
  resolveScientificAxisAtResolutionLevel,
  type ScientificDataset,
  type ScientificStoragePlane,
} from '../../src/scientific/dataset.ts'
import { copyNativePlane } from '../../src/scientific/native-plane.ts'
import { storedTiles } from '../../src/scientific/plane-storage.ts'

/** A plane at the middle of all other axes, and its size. */
export function middlePlane(
  { descriptor }: ScientificDataset,
  displayAxes: readonly [string, string],
  resolutionLevel = 0,
) {
  const length = (id: string) =>
    resolveScientificAxisAtResolutionLevel(descriptor, id, resolutionLevel).length
  const fixedIndices = descriptor.axes
    .filter(({ id }) => !displayAxes.includes(id))
    .map(({ id }) => ({ axisId: id, index: length(id) >> 1 }))
  const plane: ScientificStoragePlane = { displayAxes, fixedIndices, resolutionLevel }
  return { plane, width: length(displayAxes[0]), height: length(displayAxes[1]) }
}

export async function readArea(
  dataset: ScientificDataset,
  plane: ScientificStoragePlane,
  area: CropOptions,
) {
  const { sampleType, components } = dataset.descriptor
  const pixel = rasterSampleBytes(sampleType) * components.length
  const data = new Uint8Array(area.width * area.height * pixel)
  const request = normalizeScientificPlaneReadRequest(dataset.descriptor, { ...plane, ...area })
  await copyNativePlane(dataset, request, data, area.width)
  return { data, pixel }
}

/** Reads a plane one stored tile at a time, in the stated shape, and says what was decoded. */
export async function readStoredTiles(
  dataset: ScientificDataset,
  { plane, width, height }: ReturnType<typeof middlePlane>,
) {
  const { storage } = dataset
  const stated = await storage?.plane(plane)
  if (!storage || !stated) return
  const [tileWidth, tileHeight] = stated.tile
  const { tiles, starts } = storage.counts
  const picture: number[][] = Array.from({ length: height }, () => [])
  for (let y = 0; y < height; y += tileHeight)
    for (let x = 0; x < width; x += tileWidth) {
      const area = {
        x,
        y,
        width: Math.min(tileWidth, width - x),
        height: Math.min(tileHeight, height - y),
      }
      const { data, pixel } = await readArea(dataset, plane, area)
      for (let row = 0; row < area.height; row++) {
        const start = row * area.width * pixel
        picture[y + row]?.push(...data.subarray(start, start + area.width * pixel))
      }
    }
  const decoded = { tiles: storage.counts.tiles - tiles, starts: storage.counts.starts - starts }
  const complete = await readArea(dataset, plane, { x: 0, y: 0, width, height })
  return {
    ...stated,
    ...decoded,
    stored: storedTiles(stated.tile, { x: 0, y: 0, width, height }),
    same: Buffer.from(picture.flat()).equals(complete.data),
  }
}
