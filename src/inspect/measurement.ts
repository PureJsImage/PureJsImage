import { peakProfile } from '../analysis/measurements/inspect.ts'
import { maxPixels } from '../analysis/measurements/request.ts'
import { resolveMeasurementLimits } from '../analysis/measurements/source.ts'
import type { GeoRasterDatasetSummary, GeoRasterDocument } from '../geo/readers/index.ts'
import type { ScientificDocument } from '../scientific/reader.ts'
import { unitField } from './describe.ts'
import type { MapsAndArrays } from './discover.ts'
import type { Operation } from './operations.ts'
import type { Inspection } from './types.ts'

function spatial(width: number, height: number) {
  const side = width * height <= maxPixels ? maxPixels : Math.sqrt(maxPixels)
  return { x: 0, y: 0, width: Math.min(width, side), height: Math.min(height, side) }
}

type NativeDocument = ScientificDocument | GeoRasterDocument | MapsAndArrays

const scientific = (doc: NativeDocument): doc is ScientificDocument =>
  doc.datasets.every((d) => !('diagnostics' in d))

export function measurement(
  doc: NativeDocument,
  report: Inspection,
  selected?: number,
): Operation | undefined {
  if (!scientific(doc)) {
    const datasets: MapsAndArrays['datasets'] = doc.datasets
    const band = (id: string) =>
      datasets.find((d): d is GeoRasterDatasetSummary => d.id === id && 'diagnostics' in d)
    const red = band('B04')
    const nir = band('B08')
    const name = 'ndvi'
    const about = 'Measure vegetation from B04 and B08.'
    if (!red || !nir) return { name, about, reason: 'Supply both native 10 m bands B04 and B08.' }
    const { width, height } = red.descriptor.grid
    const area = width * height > maxPixels ? ' in the upper left' : ''
    const maskClouds = datasets.some((d) => d.id === 'SCL_20m')
    return {
      name,
      about: `Measure vegetation${area} ${maskClouds ? 'with' : 'without'} cloud screening.`,
      reader: 'sentinel2',
      request: {
        schemaVersion: 1,
        operation: name,
        datasetId: 'B04',
        roi: spatial(width, height),
        maskClouds,
      },
    }
  }
  const reader =
    doc.reader.id === 'purejsimage/bcf'
      ? 'bcf'
      : doc.reader.id === 'purejsimage/envi'
        ? 'envi'
        : 'wdf'
  const name = 'peak-ratio'
  const about = 'Measure the mean of the corrected A/B ratios.'
  const unavailable = (reason: string): Operation => ({ name, about, reason })
  const limits = resolveMeasurementLimits(undefined)
  const bytes = report.resources.reduce((sum, r) => sum + r.byteLength, 0)
  const { datasetId, reason } = peakProfile(doc)
  const index = doc.datasets.findIndex((d) => d.id === datasetId)
  if (selected !== undefined && index !== selected && index >= 0) return
  if (reason) return unavailable(reason)
  if (bytes > limits.maxIdentityBytes)
    return unavailable(
      'The input exceeds maxIdentityBytes. Use a smaller file or raise the measurement limit.',
    )
  const axes = doc.datasets[index]?.descriptor.axes
  const width = axes?.find((a) => a.id === 'x')?.length
  const height = axes?.find((a) => a.id === 'y')?.length
  const spectralAxis = reader === 'wdf' ? 'shift' : reader === 'bcf' ? 'energy' : 'channel'
  const axis = axes?.find((a) => a.id === spectralAxis)
  const { unit } = unitField(axis?.unit)
  const c = axis?.coordinates
  if (!width || !height || !unit || !axis || !c || (c.type !== 'linear' && c.type !== 'lookup'))
    return unavailable('Supply a spatial map with a calibrated spectral axis.')
  if (axis.length > 1_000_000) return unavailable('Choose at most 1,000,000 channels.')
  const window = (fraction: number) => {
    const i = Math.round((axis.length - 1) * fraction)
    const center = c.type === 'linear' ? c.origin + c.step * i : c.values[i]
    return center === undefined || !Number.isFinite(center)
      ? undefined
      : { from: center, to: center }
  }
  const peakA = window(1 / 3),
    backgroundA = window(0),
    peakB = window(2 / 3),
    backgroundB = window(1)
  if (
    !peakA ||
    !peakB ||
    !backgroundA ||
    !backgroundB ||
    new Set([peakA.from, peakB.from, backgroundA.from, backgroundB.from]).size < 4
  )
    return unavailable(
      'Choose peaks and backgrounds explicitly. The example needs four distinct channel centers.',
    )
  const area = width * height > maxPixels ? ' in the upper left' : ''
  return {
    name,
    about: `For the mean of A/B ratios${area}, replace all four example windows in ${unit} (use {"nearest":position} for a single peak and inclusive bounds for backgrounds) and remove --example.`,
    reader,
    example: true,
    request: {
      schemaVersion: 1,
      operation: name,
      datasetId,
      roi: spatial(width, height),
      spectralAxis,
      unit,
      peakA,
      backgroundA,
      peakB,
      backgroundB,
    },
  }
}
