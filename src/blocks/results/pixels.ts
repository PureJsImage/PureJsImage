import { arrays, copyTile } from '../../engine/tile.ts'
import type { EngineValue } from '../../engine/types.ts'
import type { CropOptions } from '../../pipeline.ts'
import type { ScientificAxisDescriptor, ScientificConversion } from '../../scientific/dataset.ts'
import type { NumericArray, NumericSampleType } from '../../scientific/numeric-tile.ts'
import { type Context, imageBytes, ownValue, type Step, sourceArea, wholeArea } from '../step.ts'

/** Every sample of a step. */
export interface PixelsResult {
  readonly width: number
  readonly height: number
  /** Sample `c` of pixel `x, y` is `data[(y * width + x) * components.length + c]`. */
  readonly data: NumericArray
  readonly sampleType: NumericSampleType
  readonly components: readonly {
    readonly id: string
    readonly unit?: string
    /** Set when the samples are the numbers of the file. The value is `sample * scale + offset`. */
    readonly conversion?: ScientificConversion
    /** Stored numbers that mean "nothing was measured here". NaN always means it. */
    readonly missing?: readonly (number | bigint)[]
  }[]
  /** Horizontal and vertical axis with their units and coordinates. */
  readonly axes: readonly ScientificAxisDescriptor[]
  /** The area covered, in full-resolution pixels of the source image. */
  readonly region: Readonly<CropOptions>
}

/** Every sample in one array, with the facts that give it a meaning. */
export function pixelsOf(context: Context, step: Step): EngineValue<PixelsResult> {
  const { image, components, layout } = step
  const { width, height, channels, type } = image
  return ownValue(context, {
    key: `${image.key}:pixels`,
    name: 'pixels',
    needs: [],
    image,
    block: 256,
    bytes: imageBytes(image),
    begin() {
      const data = new arrays[type](width * height * channels)
      const all = { x: 0, y: 0, width, height, channels, stride: width * channels, data }
      return {
        add: (tile) => copyTile(tile, all),
        finish: () => ({
          width,
          height,
          data,
          sampleType: type,
          components: components.map(({ id, unit, conversion, missing }) => ({
            id,
            ...(unit ? { unit } : {}),
            ...(conversion ? { conversion } : {}),
            ...(missing.length ? { missing } : {}),
          })),
          axes: layout.axes,
          region: sourceArea(layout, wholeArea(image)),
        }),
      }
    },
  })
}
