import { rasterSampleBytes } from '../sample-bytes.ts'
import type {
  ScientificAxisDescriptor,
  ScientificComponentDescriptor,
} from '../scientific/dataset.ts'
import type { PhotoMetadata } from './discover.ts'
import { photoGeometry } from './geometry.ts'
import { displayPlane } from './limits.ts'
import { discoveryBytes } from './source.ts'
import type { InspectedDataset, Inspection } from './types.ts'

export { photoGeometry } from './geometry.ts'

// Do not forward arbitrary channel names, dataset paths, CRS text, or embedded labels.
export function unitField(value: string | undefined) {
  return value && /^[\p{L}\d%°Åµ²³⁻+*·^./()_-]{1,24}$/u.test(value) && !value.startsWith('/')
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

export function nextStep(
  dataset: InspectedDataset,
  count: number,
  reader: string,
  limits: Inspection['limits'],
  explicitReader?: string,
  isDefault = false,
  explicitDataset = false,
): Pick<Inspection, 'next' | 'message'> {
  if (dataset.operations.includes('preview')) {
    const maxBytes = limits.maxWorkingBytes
    const args = explicitReader ? ['--reader', explicitReader] : []
    if (count > 1 || explicitDataset) args.push('--dataset', String(dataset.index))
    const choices = dataset.axes.filter(
      (axis) => axis.length > 1 && !dataset.plane?.includes(axis.id),
    )
    for (const axis of choices) args.push('--at', `${axis.id}=0`)
    const { width, height, sampleType, components } = dataset
    if (width && height && sampleType && components) {
      const bytes = components.length * rasterSampleBytes(sampleType)
      const [x, y] = planeIndices(dataset)
      const level = previewLevel(dataset, 512)
      const size = displayPlane(
        { width: level?.lengths[x] ?? width, height: level?.lengths[y] ?? height },
        { width: 512, height: 512 },
        bytes,
        !!dataset.regionReads,
        maxBytes,
      )
      // These uncompressed readers must fetch at least the selected rows outside
      // the shared header. Decoded size is not a read estimate for compressed tiles.
      if (
        size &&
        ['purejsimage/gsf', 'purejsimage/envi', 'purejsimage/geo/srtm-hgt'].includes(reader)
      ) {
        if (width * size.height * bytes - discoveryBytes > limits.maxExecutionBytes)
          return {
            message:
              'The preview exceeds maxExecutionBytes. Choose a smaller "region" or raise the read budget.',
          }
        if (
          size.sampled &&
          width * bytes > discoveryBytes &&
          size.height > limits.maxExecutionReads
        )
          return {
            message:
              'The sampled rows exceed maxExecutionReads. Choose a smaller "height" or raise the read budget.',
          }
      }
      if (!size) {
        if (!dataset.regionReads)
          return {
            message:
              'The reader needs the full plane. Use a smaller source or increase maxWorkingBytes.',
          }
        const edge = Math.min(512, Math.floor(Math.sqrt(maxBytes / (Math.max(4, bytes) + 4))))
        if (!edge)
          return { message: 'Increase maxWorkingBytes to hold at least one display sample.' }
        const w = Math.min(edge, width)
        const h = Math.min(edge, height)
        const region = [Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h].join(',')
        return {
          next: ['preview', 'INPUT', ...args, '--region', region, '--output', 'preview.png'],
          message:
            'The full plane exceeds the preview budget. The example selects a central region in source pixels.',
        }
      }
    }
    return {
      next: ['preview', 'INPUT', ...args, '--output', 'preview.png'],
      ...(choices.length || count > 1
        ? {
            message:
              count > 1 && isDefault
                ? `This file has ${count} datasets. "dataset" ${dataset.index} is the main picture and the default.${choices.length ? ' The example uses index 0 on each extra axis.' : ''}`
                : `This file has ${count} dataset${count === 1 ? '' : 's'}. The example uses "dataset" ${dataset.index} and index 0 on each extra axis.`,
          }
        : {}),
    }
  }
  if (['purejsimage/wdf', 'purejsimage/bcf', 'purejsimage/envi'].includes(reader)) {
    return { next: ['inspect', '--reader', reader.slice(12), '--input', 'INPUT', '--verbose'] }
  }
  return {
    message:
      'Inspect the axes before choosing a native selection. There is no default image plane.',
  }
}
