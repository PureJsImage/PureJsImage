import { invalidInput } from '../errors.ts'
import type { Change } from '../programs/types.ts'
import type { WrittenAxis, WrittenImage } from '../programs/writer.ts'
import { mergedMarkers, missingMarkers } from './tiles.ts'
import { isMap, pixelScale } from './units.ts'

export interface StackAxes {
  readonly t?: WrittenAxis
  readonly c?: WrittenAxis
  readonly z?: WrittenAxis
}

/** OME files know time, channel and depth. */
export function stackAxes({ axes = [] }: WrittenImage): StackAxes {
  const found: Record<string, WrittenAxis> = {}
  for (const axis of axes) {
    if (!['t', 'c', 'z'].includes(axis.name) || found[axis.name])
      throw invalidInput(
        `An OME file has the axes t, c and z, each once. It cannot hold ${axis.name}.`,
      )
    found[axis.name] = axis
  }
  return found
}

/** The positions of planes that are not evenly spaced. */
export function unevenChanges(axis: WrittenAxis | undefined, format: string): Change[] {
  const { positions, unit } = axis ?? {}
  if (!axis || !positions) return []
  const [first = 0, last = first] = [positions[0], positions.at(-1)]
  const round = (value: number) => Number(value.toPrecision(4))
  return [
    {
      code: 'UNITS_DROPPED',
      message: `The planes along ${axis.name} are not evenly spaced. ${format} has no field for their positions, which go from ${round(first)} to ${round(last)}${unit ? ` ${unit}` : ''}.`,
    },
  ]
}

export function omeChanges(image: WrittenImage, format: string): Change[] {
  const changes: Change[] = []
  const { marker, others } = missingMarkers(image)
  if (others.length > 0) changes.push(mergedMarkers(marker, others))
  if (isMap(image))
    changes.push({
      code: 'POSITION_DROPPED',
      message: `${format} has no field for a map position.`,
    })
  const scale = pixelScale(image)
  if (scale && (scale.x < 0 || scale.y < 0))
    changes.push({
      code: 'POSITION_DROPPED',
      message: `${format} counts from the top left. The image was mirrored in its own coordinates.`,
    })
  return changes
}
