import { invalidInput, unsupportedOperation } from '../../errors.ts'
import {
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  requiredString,
  resolveScientificAxisAtResolutionLevel,
  type ScientificAffineTransform,
  type ScientificAxisDescriptor,
  type ScientificAxisIndex,
} from '../../scientific/dataset.ts'
import { canonicalJson } from '../canonical-json.ts'
import type { RoiPoint } from '../roi.ts'

export interface PlaneBinding {
  /** Session-specific for inspection. Saved results must use content identities. */
  readonly sourceId: string
  readonly datasetId: string
  readonly displayAxes: readonly [string, string]
  readonly fixedIndices: readonly ScientificAxisIndex[]
  readonly resolutionLevel?: number
  /** One additional varying axis, for example energy in a spectrum image. */
  readonly seriesAxis?: string
}

export interface CoordinateFrame extends PlaneBinding {
  readonly space: 'dataset' | 'level'
  readonly vendorInvalid?: true
  readonly resolutionLevel: number
  readonly width: number
  readonly height: number
  readonly axes: readonly [ScientificAxisDescriptor, ScientificAxisDescriptor]
  /** Lengths at this level, in the same order as fixedIndices. */
  readonly fixedAxisLengths?: readonly number[]
  readonly series?: ScientificAxisDescriptor
}

export function coordinateFrame(
  descriptor: NormalizedScientificDatasetDescriptor,
  binding: PlaneBinding,
): CoordinateFrame {
  const {
    sourceId,
    datasetId,
    displayAxes,
    fixedIndices,
    seriesAxis,
    resolutionLevel = 0,
  } = binding
  const plane = normalizeScientificPlaneReadRequest(descriptor, {
    displayAxes,
    resolutionLevel,
    fixedIndices:
      seriesAxis === undefined ? fixedIndices : [...fixedIndices, { axisId: seriesAxis, index: 0 }],
  })
  const axis = (id: string) => {
    const {
      entries: _entries,
      name: _name,
      ...value
    } = resolveScientificAxisAtResolutionLevel(descriptor, id, resolutionLevel)
    if (
      id !== seriesAxis &&
      value.coordinates.type !== 'linear' &&
      value.coordinates.type !== 'index'
    )
      throw unsupportedOperation('An affine frame needs linear or index spatial axes')
    return Object.freeze(value)
  }
  const bcf = descriptor.metadata?.bcf
  const axes: CoordinateFrame['axes'] = [axis(displayAxes[0]), axis(displayAxes[1])]
  const fixed = plane.fixedIndices.filter((v) => v.axisId !== seriesAxis)
  const lengths = fixed.map(
    ({ axisId }) =>
      resolveScientificAxisAtResolutionLevel(descriptor, axisId, resolutionLevel).length,
  )
  return Object.freeze({
    sourceId: requiredString(sourceId, 'sourceId'),
    datasetId: requiredString(datasetId, 'datasetId'),
    ...(bcf && typeof bcf === 'object' && 'valid' in bcf && bcf.valid === false
      ? { vendorInvalid: true as const }
      : {}),
    space: resolutionLevel === 0 ? 'dataset' : 'level',
    resolutionLevel,
    axes: Object.freeze(axes),
    displayAxes: plane.displayAxes,
    fixedIndices: Object.freeze(fixed),
    ...(fixed.length ? { fixedAxisLengths: Object.freeze(lengths) } : {}),
    width: plane.width,
    height: plane.height,
    ...(seriesAxis === undefined ? {} : { seriesAxis, series: axis(seriesAxis) }),
  })
}

export function requireFrame(actual: CoordinateFrame, expected: CoordinateFrame) {
  if (canonicalJson(actual) !== canonicalJson(expected))
    throw invalidInput('Frame mismatch: check source, dataset, axes, plane, level and calibration')
}

export type AffineMatrix = ScientificAffineTransform

export function mapPoint(m: AffineMatrix, p: RoiPoint): RoiPoint {
  const x = m[0] * p.x + m[1] * p.y + m[2]
  const y = m[3] * p.x + m[4] * p.y + m[5]
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw invalidInput('Non-finite mapped point')
  return { x, y }
}

export function inverseAffine(m: AffineMatrix): AffineMatrix {
  if (!Array.isArray(m) || m.length !== 6 || !m.every(Number.isFinite))
    throw invalidInput('Expected six finite affine coefficients')
  const scale = Math.max(Math.abs(m[0]), Math.abs(m[1]), Math.abs(m[3]), Math.abs(m[4]))
  const a = m[0] / scale,
    b = m[1] / scale,
    d = m[3] / scale,
    e = m[4] / scale
  const det = a * e - b * d
  if (!scale || Math.abs(det) < 1e-12 * (a * a + b * b + d * d + e * e))
    throw invalidInput('Singular or ill-conditioned affine transform')
  const i = e / det / scale,
    j = -b / det / scale,
    k = -d / det / scale,
    l = a / det / scale
  const result: AffineMatrix = [i, j, -i * m[2] - j * m[5], k, l, -k * m[2] - l * m[5]]
  if (!result.every(Number.isFinite)) throw invalidInput('Non-finite affine inverse')
  return Object.freeze(result)
}

/** Apply first, then second. Both operate on continuous pixel boundaries. */
export function thenAffine(first: AffineMatrix, second: AffineMatrix): AffineMatrix {
  const [a, b, c, d, e, f] = first
  const [g, h, i, j, k, l] = second
  const result: AffineMatrix = [
    g * a + h * d,
    g * b + h * e,
    g * c + h * f + i,
    j * a + k * d,
    j * b + k * e,
    j * c + k * f + l,
  ]
  inverseAffine(result)
  return Object.freeze(result)
}

export function physicalAxes(frame: CoordinateFrame): AffineMatrix {
  const [x, y] = frame.axes
  if (!x.unit || !y.unit || x.coordinates.type !== 'linear' || y.coordinates.type !== 'linear')
    throw unsupportedOperation(
      'Physical coordinates require linear calibration and units on both axes',
    )
  const { step: a, origin: u } = x.coordinates
  const { step: e, origin: v } = y.coordinates
  const matrix: AffineMatrix = [a, 0, u - a / 2, 0, e, v - e / 2]
  inverseAffine(matrix)
  return matrix
}

/** Remove round-off at integer grid bounds after a unit conversion. Never round sample centers. */
export function pixelBoundary(n: number) {
  const edge = Math.round(n)
  return Math.abs(n - edge) <= 4 * Number.EPSILON * Math.max(1, Math.abs(n)) ? edge : n
}

export function imageBoundary(toImage: AffineMatrix, point: RoiPoint): RoiPoint {
  const { x, y } = mapPoint(toImage, point)
  return { x: pixelBoundary(x), y: pixelBoundary(y) }
}

export type RegistrationEvidence =
  | { readonly kind: 'supplied'; readonly reference: string }
  | { readonly kind: 'reader'; readonly reference: string }
  | { readonly kind: 'landmarks'; readonly reference: string }
  | { readonly kind: 'identity' }

export interface Registration {
  readonly from: CoordinateFrame
  readonly to: CoordinateFrame
  readonly forward: AffineMatrix
  readonly inverse: AffineMatrix
  /** Polygon clipped at every intermediate acquisition boundary. In destination pixels. */
  readonly footprint: readonly RoiPoint[]
  readonly steps: readonly {
    readonly frame: CoordinateFrame
    readonly matrix: AffineMatrix
    readonly evidence: RegistrationEvidence
  }[]
}

const identity: AffineMatrix = Object.freeze([1, 0, 0, 0, 1, 0])
export function corners(x: number, y: number, width: number, height: number): readonly RoiPoint[] {
  return [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ]
}

// Clip a convex footprint, retaining all vertices of a rotated or reflected plane.
function clip(points: readonly RoiPoint[], axis: 'x' | 'y', edge: number, above: boolean) {
  const result: RoiPoint[] = []
  let p = points.at(-1)
  if (!p) return result
  for (const q of points) {
    const inside = q[axis] >= edge === above
    if (inside !== (p[axis] >= edge === above)) {
      const t = (edge - p[axis]) / (q[axis] - p[axis])
      result.push({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) })
    }
    if (inside) result.push(q)
    p = q
  }
  return result
}

function chain(from: CoordinateFrame, steps: Registration['steps']): Registration {
  if (!steps.length || steps.length > 32)
    throw invalidInput('Choose a path of 1 to 32 directed mappings')
  let forward = identity
  let to = from
  let footprint = corners(0, 0, from.width, from.height)
  for (const { frame, matrix } of steps) {
    forward = thenAffine(forward, matrix)
    to = frame
    footprint = footprint.map((p) => mapPoint(matrix, p))
    footprint = clip(clip(footprint, 'x', 0, true), 'x', to.width, false)
    footprint = clip(clip(footprint, 'y', 0, true), 'y', to.height, false)
  }
  // Use local coordinates to retain the area of tiny footprints far from (0,0).
  const origin = footprint[0]
  let area = 0
  if (origin) {
    for (let i = 2; i < footprint.length; i++) {
      const p = footprint[i - 1],
        q = footprint[i]
      if (p && q) area += (p.x - origin.x) * (q.y - origin.y) - (q.x - origin.x) * (p.y - origin.y)
    }
  }
  if (!Number.isFinite(area) || !area)
    throw invalidInput('Registration has no usable acquisition overlap')
  return Object.freeze({
    from,
    to,
    forward,
    inverse: inverseAffine(forward),
    steps: Object.freeze(steps),
    footprint: Object.freeze(footprint.map((p) => Object.freeze(p))),
  })
}

export function registerFrames(
  from: CoordinateFrame,
  to: CoordinateFrame,
  matrix: AffineMatrix,
  evidence: RegistrationEvidence,
): Registration {
  if (from.vendorInvalid || to.vendorInvalid)
    throw unsupportedOperation('Vendor-invalid plane is available only for inspection')
  if (evidence?.kind === 'identity') {
    requireFrame(from, to)
    if (canonicalJson(matrix) !== canonicalJson(identity))
      throw invalidInput('Identity requires the identity matrix')
  } else {
    if (!evidence || !['supplied', 'reader', 'landmarks'].includes(evidence.kind))
      throw unsupportedOperation(
        'Missing alignment evidence: supply a transform or paired landmarks',
      )
    requiredString(evidence.reference, 'registration evidence')
  }
  inverseAffine(matrix)
  const copy: AffineMatrix = [...matrix]
  return chain(from, [
    Object.freeze({
      frame: to,
      matrix: Object.freeze(copy),
      evidence: Object.freeze({ ...evidence }),
    }),
  ])
}

export function identityRegistration(frame: CoordinateFrame) {
  return registerFrames(frame, frame, identity, { kind: 'identity' })
}

export function composeRegistration(first: Registration, second: Registration) {
  requireFrame(first.to, second.from)
  return chain(first.from, [...first.steps, ...second.steps])
}

export function reverseRegistration(registration: Registration) {
  const { from, to, steps } = registration
  return chain(
    to,
    steps
      .map(({ matrix, evidence }, i) =>
        Object.freeze({
          frame: steps[i - 1]?.frame ?? from,
          matrix: inverseAffine(matrix),
          evidence,
        }),
      )
      .reverse(),
  )
}

/** Caller must identify the shared physical coordinate system independently. */
export function calibratedRegistration(
  from: CoordinateFrame,
  to: CoordinateFrame,
  reference: string,
  swap = false,
) {
  const target = swap ? [to.axes[1], to.axes[0]] : to.axes
  if (from.axes.some((a, i) => a.unit !== target[i]?.unit))
    throw invalidInput('Physical units must match exactly in the selected order')
  const physical = physicalAxes(from)
  return registerFrames(
    from,
    to,
    thenAffine(
      swap ? thenAffine(physical, [0, 1, 0, 1, 0, 0]) : physical,
      inverseAffine(physicalAxes(to)),
    ),
    { kind: 'supplied', reference },
  )
}

/** Keep inspection available when there is no unique, defensible path. */
export function inspectRegistration(
  from: CoordinateFrame,
  to: CoordinateFrame,
  paths: readonly Registration[] = [],
) {
  if (from.vendorInvalid || to.vendorInvalid)
    return { ok: false, code: 'INVALID_PLANE', required: 'a vendor-valid plane' } as const
  if (!paths.length)
    return {
      ok: false,
      code: 'MISSING_ALIGNMENT',
      required: 'paired landmarks or a directed transform with provenance',
    } as const
  const registration = paths[0]
  if (!registration || paths.length !== 1)
    return { ok: false, code: 'AMBIGUOUS_ALIGNMENT', required: 'one explicit path' } as const
  if (
    canonicalJson(from) !== canonicalJson(registration.from) ||
    canonicalJson(to) !== canonicalJson(registration.to)
  )
    return {
      ok: false,
      code: 'FRAME_MISMATCH',
      required: 'registration for the selected source, plane and calibration',
    } as const
  return { ok: true, registration } as const
}
