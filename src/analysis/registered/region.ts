import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificDatasetDescriptor,
  positiveInteger,
} from '../../scientific/dataset.ts'
import { normalizeRoi, type Roi, type RoiPoint } from '../roi.ts'
import {
  type AffineMatrix,
  type CoordinateFrame,
  corners,
  imageBoundary,
  inverseAffine,
  mapPoint,
  physicalAxes,
  type Registration,
  thenAffine,
} from './frame.ts'

export function planeDescriptor(frame: CoordinateFrame): NormalizedScientificDatasetDescriptor {
  return normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      ...frame.axes,
      ...frame.fixedIndices.map(({ axisId, index }, i) => ({
        id: axisId,
        length: frame.fixedAxisLengths?.[i] ?? index + 1,
        coordinates: { type: 'index' },
        kind: 'index',
      })),
    ],
    sampleType: 'uint8',
    components: [{ id: 'value', kind: 'scalar' }],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [frame.displayAxes] },
    },
  })
}

export function planeRoi(frame: CoordinateFrame, value: unknown) {
  const roi = normalizeRoi(value, planeDescriptor(frame), { maxPointsPerGeometry: 4096 })
  if (
    roi.axisIds[0] !== frame.displayAxes[0] ||
    roi.axisIds[1] !== frame.displayAxes[1] ||
    frame.fixedIndices.some(
      (p) => (roi.fixedIndices.find((f) => f.axisId === p.axisId)?.index ?? 0) !== p.index,
    )
  )
    throw invalidInput('ROI does not belong to the selected plane')
  if (roi.geometry.kind !== 'rectangle' && roi.geometry.kind !== 'polygon')
    throw unsupportedOperation(
      'Registered measurements require a rectangle or a polygon without holes',
    )
  return roi
}

function inPolygon(points: readonly RoiPoint[], x: number, y: number, physical: boolean) {
  let inside = false
  let a = points.at(-1)
  if (!a) return false
  // A conversion to physical units can move a center on a closed edge by a few
  // rounding units. Bound the cross-product error in each axis's own units.
  const ex = physical ? 4 * Number.EPSILON * Math.abs(x) : 0
  const ey = physical ? 4 * Number.EPSILON * Math.abs(y) : 0
  for (let i = 0; i < points.length; i++) {
    const b = points[i]
    if (!b) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const cross = (x - a.x) * dy - (y - a.y) * dx
    if (
      Math.abs(cross) <= ex * Math.abs(dy) + ey * Math.abs(dx) &&
      x >= Math.min(a.x, b.x) - ex &&
      x <= Math.max(a.x, b.x) + ex &&
      y >= Math.min(a.y, b.y) - ey &&
      y <= Math.max(a.y, b.y) + ey
    )
      return true
    if (a.y > y !== b.y > y && cross < 0 === b.y > a.y) inside = !inside
    a = b
  }
  return inside
}

export function member(roi: Roi, x: number, y: number): boolean {
  const g = roi.geometry
  if (g.kind === 'rectangle') return x >= g.x && x < g.x + g.width && y >= g.y && y < g.y + g.height
  return g.kind === 'polygon' && inPolygon(g.points, x, y, roi.coordinateSpace === 'physical')
}

export interface DetectorMask {
  readonly x: number
  readonly y: number
  readonly data: Uint8Array
  /** Native centers inside the requested ROI but outside one of its acquisition domains. */
  readonly outsideOverlap: number
}

export interface RegionLimits {
  readonly tileWidth?: number
  readonly maxCandidates?: number
}

export function planRegisteredRegion(
  registration: Registration,
  value: unknown,
  limits: RegionLimits = {},
) {
  const { from, to, forward, inverse } = registration
  if (from.seriesAxis) throw invalidInput('Fix the source plane before drawing a region')
  const roi = planeRoi(from, value)
  const { geometry: g } = roi
  if (g.kind !== 'rectangle' && g.kind !== 'polygon') throw invalidInput('Expected area ROI')
  const points = g.kind === 'rectangle' ? corners(g.x, g.y, g.width, g.height) : g.points
  const physical = roi.coordinateSpace === 'physical' ? physicalAxes(from) : undefined
  const toImage = physical ? inverseAffine(physical) : undefined
  const imagePoints = toImage ? points.map((p) => imageBoundary(toImage, p)) : points
  const toRegion = physical ? thenAffine(inverse, physical) : inverse
  const vertices = Object.freeze(imagePoints.map((p) => Object.freeze(mapPoint(forward, p))))
  const xs = vertices.map((p) => p.x),
    ys = vertices.map((p) => p.y)
  const x = Math.max(0, Math.min(to.width, Math.floor(Math.min(...xs))))
  const y = Math.max(0, Math.min(to.height, Math.floor(Math.min(...ys))))
  const width = Math.max(0, Math.min(to.width, Math.ceil(Math.max(...xs))) - x)
  const height = Math.max(0, Math.min(to.height, Math.ceil(Math.max(...ys))) - y)
  const tileWidth = positiveInteger(limits.tileWidth ?? 256, 'tileWidth')
  const candidates = width * height
  if (
    tileWidth > 65536 ||
    !Number.isSafeInteger(candidates) ||
    candidates > positiveInteger(limits.maxCandidates ?? 16777216, 'maxCandidates') ||
    candidates * points.length > 500_000_000
  )
    throw limitExceeded('Registered region exceeds candidate or tile limit')
  // Check every intermediate frame. A composed matrix alone loses intermediate cropping.
  let matrix: AffineMatrix = inverse
  const domains: { matrix: AffineMatrix; width: number; height: number }[] = []
  let frame = from
  for (const step of registration.steps) {
    domains.push({ matrix, width: frame.width, height: frame.height })
    frame = step.frame
    matrix = thenAffine(matrix, step.matrix)
  }
  // Extents are convex, so an affine image of each ROI edge is in bounds
  // exactly when both endpoints are. A vertex may lie on the upper boundary.
  const clipped = imagePoints.some((point) => {
    let p = point
    if (p.x < 0 || p.y < 0 || p.x > from.width || p.y > from.height) return true
    for (const step of registration.steps) {
      p = mapPoint(step.matrix, p)
      if (p.x < 0 || p.y < 0 || p.x > step.frame.width || p.y > step.frame.height) return true
    }
    return false
  })
  function classifyCenter(i: number, j: number) {
    const u = i + 0.5,
      v = j + 0.5
    if (
      !member(
        roi,
        toRegion[0] * u + toRegion[1] * v + toRegion[2],
        toRegion[3] * u + toRegion[4] * v + toRegion[5],
      )
    )
      return 0
    for (let n = 0; n < domains.length; n++) {
      const domain = domains[n]
      if (!domain) continue
      const m = domain.matrix
      const px = m[0] * u + m[1] * v + m[2],
        py = m[3] * u + m[4] * v + m[5]
      if (px < 0 || py < 0 || px >= domain.width || py >= domain.height) return -1
    }
    return 1
  }
  function contains(i: number, j: number) {
    return (
      Number.isSafeInteger(i) &&
      Number.isSafeInteger(j) &&
      i >= x &&
      j >= y &&
      i < x + width &&
      j < y + height &&
      classifyCenter(i, j) === 1
    )
  }
  function* masks(signal?: AbortSignal): Generator<DetectorMask> {
    throwIfAborted(signal)
    if (!candidates) return
    for (let j = y; j < y + height; j++) {
      for (let start = x; start < x + width; start += tileWidth) {
        throwIfAborted(signal)
        const data = new Uint8Array(Math.min(tileWidth, x + width - start))
        let outsideOverlap = 0
        for (let k = 0; k < data.length; k++) {
          const state = classifyCenter(start + k, j)
          if (state === 1) data[k] = 1
          else if (state < 0) outsideOverlap++
        }
        yield { x: start, y: j, data, outsideOverlap }
      }
    }
  }
  return Object.freeze({
    registration,
    roi,
    vertices,
    bounds: Object.freeze({ x, y, width, height }),
    candidates,
    tileWidth,
    clipped,
    contains,
    masks,
  })
}
