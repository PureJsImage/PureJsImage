import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayValue, finiteNumber, recordValue, requiredString } from '../../scientific/dataset.ts'
import { measurementJson, measurementKeys } from '../measurements/request.ts'
import type { CountRecipe, CountWindow } from './counts.ts'
import type { Landmark, LandmarkFit } from './fit.ts'
import type { AffineMatrix } from './frame.ts'
import type { PatchRequest } from './patch-plan.ts'

/** Evidence is deliberately separate from the reusable ROI and window definitions. */
export type Alignment = {
  readonly pairId: string
  readonly direction: 'image-to-detector'
} & (
  | { readonly kind: 'supplied'; readonly matrix: AffineMatrix; readonly reference: string }
  | ({ readonly kind: 'landmarks' } & LandmarkFit)
)

export interface PatchExample
  extends Pick<
    PatchRequest,
    'size' | 'spacing' | 'overlap' | 'halo' | 'sampling' | 'layout' | 'padding' | 'extent'
  > {
  readonly channel: number
  readonly scale?: { readonly gain: number; readonly bias: number }
  readonly policy: 'core' | 'mean'
  /** Omit for an identity predictor. Threshold labels require core ownership. */
  readonly threshold?: number
}
export interface RegisteredRequest {
  readonly schemaVersion: 1
  readonly operation: 'registered-spectrum'
  readonly imageDataset: string
  readonly detectorDataset: string
  readonly alignment: Alignment
  readonly recipe: Pick<CountRecipe, 'roi' | 'windows'>
  readonly patches?: PatchExample
}

function object(value: unknown, keys: readonly string[], label: string) {
  const v = recordValue(value, label)
  measurementKeys(v, keys, label)
  return v
}
function label(value: unknown, field: string) {
  const s = requiredString(value, field)
  if (s.length > 128 || /\p{Cc}/u.test(s)) throw invalidInput(`Invalid ${field}`)
  return s
}
function point(value: unknown) {
  const p = object(value, ['x', 'y'], 'landmark point')
  return { x: finiteNumber(p.x, 'point.x'), y: finiteNumber(p.y, 'point.y') }
}
function landmark(raw: unknown): Landmark {
  const p = object(raw, ['from', 'to', 'role'], 'pair')
  const role = p.role === undefined ? 'fit' : p.role
  if (role !== 'fit' && role !== 'checkpoint' && role !== 'disabled')
    throw invalidInput('Invalid landmark role')
  return { role, from: point(p.from), to: point(p.to) }
}
function alignment(value: unknown): Alignment {
  if (!value)
    throw unsupportedOperation(
      'MISSING_ALIGNMENT: supply alignment with an image-to-detector matrix or landmark pairs',
    )
  const v = recordValue(value, 'alignment')
  const base = ['pairId', 'direction', 'kind']
  if (v.direction !== 'image-to-detector')
    throw invalidInput('Alignment direction must be image-to-detector')
  const pairId = label(v.pairId, 'alignment.pairId')
  if (v.kind === 'supplied') {
    measurementKeys(v, [...base, 'reference', 'matrix'], 'supplied alignment')
    const m = arrayValue(v.matrix, 'matrix')
    if (m.length !== 6) throw invalidInput('Expected six affine coefficients')
    const n = (i: number) => finiteNumber(m[i], 'matrix coefficient')
    return {
      pairId,
      direction: v.direction,
      kind: v.kind,
      reference: label(v.reference, 'reference'),
      matrix: [n(0), n(1), n(2), n(3), n(4), n(5)],
    }
  }
  if (v.kind !== 'landmarks') throw invalidInput('Unknown alignment kind')
  measurementKeys(v, [...base, 'model', 'reflected', 'pairs'], 'landmarks')
  if ((v.model !== 'affine' && v.model !== 'similarity') || typeof v.reflected !== 'boolean')
    throw invalidInput('Choose a fit model and explicit reflection')
  return {
    pairId,
    direction: v.direction,
    kind: v.kind,
    model: v.model,
    reflected: v.reflected,
    pairs: arrayValue(v.pairs, 'landmark pairs').map(landmark),
  }
}

function windowRequest(value: unknown): CountWindow {
  const v = object(value, ['name', 'unit', 'from', 'to'], 'detector window')
  return {
    name: label(v.name, 'window name'),
    unit: label(v.unit, 'window unit'),
    from: finiteNumber(v.from, 'window.from'),
    to: finiteNumber(v.to, 'window.to'),
  }
}
function vector(value: unknown, name: string): readonly [number, number] {
  const v = arrayValue(value, name)
  if (v.length !== 2) throw invalidInput(`Expected two values for ${name}`)
  return [finiteNumber(v[0], name), finiteNumber(v[1], name)]
}

function patchExample(value: unknown): PatchExample {
  const v = object(
    value,
    [
      'size',
      'spacing',
      'overlap',
      'halo',
      'channel',
      'layout',
      'sampling',
      'padding',
      'scale',
      'threshold',
      'policy',
      'extent',
    ],
    'patches',
  )
  const s = object(v.spacing, ['x', 'y', 'unit'], 'patch spacing')
  const padding = recordValue(v.padding, 'padding')
  measurementKeys(padding, padding.mode === 'edge' ? ['mode'] : ['mode', 'value'], 'padding')
  const scale = v.scale === undefined ? null : object(v.scale, ['gain', 'bias'], 'patch scale')
  const extent =
    v.extent === undefined ? null : object(v.extent, ['x', 'y', 'width', 'height'], 'patch extent')
  if (
    (v.layout !== 'CHW' && v.layout !== 'HWC') ||
    (v.sampling !== 'nearest' && v.sampling !== 'bilinear') ||
    (padding.mode !== 'edge' && padding.mode !== 'constant') ||
    (v.policy !== 'core' && v.policy !== 'mean') ||
    (v.threshold !== undefined && v.policy === 'mean')
  )
    throw invalidInput(
      'Invalid patch layout, sampling, padding or policy. Labels require core ownership',
    )
  return {
    size: vector(v.size, 'size'),
    layout: v.layout,
    sampling: v.sampling,
    policy: v.policy,
    channel: finiteNumber(v.channel, 'channel'),
    spacing: {
      x: finiteNumber(s.x, 'spacing.x'),
      y: finiteNumber(s.y, 'spacing.y'),
      unit: label(s.unit, 'spacing.unit'),
    },
    padding:
      padding.mode === 'edge'
        ? { mode: padding.mode }
        : { mode: padding.mode, value: finiteNumber(padding.value, 'padding value') },
    ...(v.overlap === undefined ? {} : { overlap: vector(v.overlap, 'overlap') }),
    ...(v.halo === undefined ? {} : { halo: finiteNumber(v.halo, 'halo') }),
    ...(v.threshold === undefined ? {} : { threshold: finiteNumber(v.threshold, 'threshold') }),
    ...(scale
      ? {
          scale: { gain: finiteNumber(scale.gain, 'gain'), bias: finiteNumber(scale.bias, 'bias') },
        }
      : {}),
    ...(extent
      ? {
          extent: {
            x: finiteNumber(extent.x, 'extent.x'),
            y: finiteNumber(extent.y, 'extent.y'),
            width: finiteNumber(extent.width, 'extent.width'),
            height: finiteNumber(extent.height, 'extent.height'),
          },
        }
      : {}),
  }
}

/** Accept only portable JSON with explicit evidence. Normalize ROI geometry against the selected image later. */
export function parseRegisteredRequest(value: unknown): RegisteredRequest {
  const raw: unknown = JSON.parse(measurementJson(value))
  const v = object(
    raw,
    [
      'schemaVersion',
      'operation',
      'imageDataset',
      'detectorDataset',
      'alignment',
      'recipe',
      'patches',
    ],
    'registered request',
  )
  if (v.schemaVersion !== 1 || v.operation !== 'registered-spectrum')
    throw invalidInput('Expected registered-spectrum request v1')
  const recipe = object(v.recipe, ['roi', 'windows'], 'recipe')
  return {
    schemaVersion: 1,
    operation: v.operation,
    imageDataset: label(v.imageDataset, 'imageDataset'),
    detectorDataset: label(v.detectorDataset, 'detectorDataset'),
    alignment: alignment(v.alignment),
    recipe: { roi: recipe.roi, windows: arrayValue(recipe.windows, 'windows').map(windowRequest) },
    ...(v.patches === undefined ? {} : { patches: patchExample(v.patches) }),
  }
}
