import type {
  ScientificAxisDescriptor,
  ScientificComponentDescriptor,
} from '../scientific/dataset.ts'
import type { PhotoMetadata } from './discover.ts'
import { photoGeometry } from './geometry.ts'
import type { InspectedDataset, Inspection } from './types.ts'

export { photoGeometry } from './geometry.ts'

// Keep the reference date and optional time zone as written. No calendar conversion.
export const timeUnit = (unit: string | undefined) =>
  unit &&
  /^[a-zµ]{1,16} since [+-]?\d{1,6}-\d{1,2}-\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,12})?)?)?(?: ?(?:Z|UTC|GMT|[+-]\d{1,2}(?::?\d{2})?))?$/iu.test(
    unit,
  )
    ? unit
    : undefined

// Do not forward arbitrary channel names, dataset paths, CRS text, or embedded labels.
export function unitField(value: string | undefined) {
  const time = timeUnit(value)
  if (time) return { unit: time }
  return value && /^[\p{L}\p{N}%°⁻+*·^./()_-]{1,24}$/u.test(value) && !value.startsWith('/')
    ? { unit: value }
    : {}
}

/** The unit of the samples, or the rule that turns stored counts into values with a unit. */
export function componentUnit(component: ScientificComponentDescriptor | undefined) {
  if (!component?.conversion) return unitField(component?.unit)
  const { scale, offset, unit } = component.conversion
  return { conversion: { scale, offset, ...unitField(unit) } }
}

export function axisKey(axis: ScientificAxisDescriptor, index: number) {
  if (axis.id === 'page') return 'frame'
  return /^(?:x|y|z|c|t|time|frame|channel|energy|shift|series|wavelength|mz|band|depth|azimuth|range|row|column|axis\d+|dim\d+)$/iu.test(
    axis.id,
  )
    ? axis.id
    : `axis-${index}`
}

export function nativeNumber(value: number) {
  return Number.isFinite(value) ? value : String(value)
}

export function describeImage(
  metadata: PhotoMetadata,
  available: boolean,
  nativeComponents?: number,
): Pick<Inspection, 'image' | 'datasets'> {
  const { hasAlpha, orientation, bitDepth, frames } = metadata
  const operations: InspectedDataset['operations'][number][] = []
  if (available) operations.push('preview')
  if (nativeComponents === 1) operations.push('point')
  if (nativeComponents) operations.push('extract')
  const { width, height } = photoGeometry(metadata)
  const channels = metadata.channels ?? metadata.components
  return {
    image: {
      width: metadata.width,
      height: metadata.height,
      displayWidth: width,
      displayHeight: height,
      ...(orientation ? { orientation } : {}),
      ...(bitDepth ? { bitDepth } : {}),
      ...(metadata.animation ? { animation: metadata.animation } : {}),
      hasAlpha,
    },
    datasets: [
      {
        index: 0,
        width,
        height,
        plane: ['x', 'y'],
        axes: [
          { id: 'x', length: width, kind: 'space', coordinates: { type: 'index' } },
          { id: 'y', length: height, kind: 'space', coordinates: { type: 'index' } },
        ],
        ...(frames ? { frames } : {}),
        ...(channels ? { channels } : {}),
        operations,
      },
    ],
  }
}

/** Positions of the default display axes in `axes` and in the lengths of each level. */
export function planeIndices({ axes, plane }: InspectedDataset): readonly [number, number] {
  return [
    axes.findIndex(({ id }) => id === plane?.[0]),
    axes.findIndex(({ id }) => id === plane?.[1]),
  ]
}

// Use the smallest overview that still supplies the requested side, independent of level order.
export function previewLevel(dataset: InspectedDataset, side: number) {
  const [x, y] = planeIndices(dataset)
  let best: NonNullable<InspectedDataset['levels']>[number] | undefined
  let area = Infinity
  for (const level of dataset.levels ?? []) {
    const w = level.lengths[x]
    const h = level.lengths[y]
    if (w && h && Math.max(w, h) >= side && w * h < area) {
      best = level
      area = w * h
    }
  }
  return best
}
