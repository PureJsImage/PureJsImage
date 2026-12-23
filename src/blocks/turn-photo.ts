import { blankTile } from '../engine/tile.ts'
import { invalidInput } from '../errors.ts'
import type { photoGeometry } from '../inspect/geometry.ts'
import { orient } from './shared/orient.ts'
import { type SourceSettings, sourceImage } from './source.ts'
import type { Layout, Step } from './step.ts'

/** A turned photo needs the original rows under each rectangle. */
export function turnPhoto(
  stored: Step,
  geometry: ReturnType<typeof photoGeometry>,
  layout: Layout,
  turned: boolean,
  band: number,
  inside: SourceSettings['inside'],
): Step {
  const { width, height } = geometry
  const { image } = stored
  const { forward: _forward, ahead: _ahead, tile: _tile, ...shape } = image
  return {
    ...stored,
    layout,
    image: sourceImage(
      {
        ...shape,
        key: `${image.key} turned`,
        width,
        height,
        // Every tile needs all rows of the file, so the tiles are as large as memory allows.
        ...(turned ? { tile: [width, Math.ceil(height * band)] } : {}),
        inputs: [image],
        needs: (area) => geometry.stored(area),
        compute(area, [tile]) {
          if (!tile) throw invalidInput('A turned photo needs its stored pixels')
          const output = blankTile(image, area)
          const { buffer } = output.data
          orient(tile, area, geometry, new Uint8Array(buffer))
          return output
        },
      },
      inside,
    ),
  }
}
