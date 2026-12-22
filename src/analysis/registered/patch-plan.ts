import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import {
  normalizeScientificPlaneReadRequest,
  positiveInteger,
  resolveScientificAxisAtResolutionLevel,
  type ScientificDataset,
  type ScientificSpatialReference,
} from '../../scientific/dataset.ts'
import { plainUnit } from '../../units.ts'
import { canonicalJson, hashCanonicalJson } from '../canonical-json.ts'
import type { RoiTileRegion } from '../roi-sampling.ts'
import {
  type AffineMatrix,
  type CoordinateFrame,
  coordinateFrame,
  inverseAffine,
  type PlaneBinding,
  physicalAxes,
  pixelBoundary,
  thenAffine,
} from './frame.ts'
import { planeRoi } from './region.ts'

type Size = readonly [width: number, height: number]
export interface PatchRequest {
  readonly binding: PlaneBinding
  readonly extent?: RoiTileRegion
  readonly roi?: unknown
  readonly spacing: { readonly x: number; readonly y: number; readonly unit: string }
  readonly size: Size
  readonly stride?: Size
  readonly overlap?: Size
  /** Excluded from both ownership and averaging. Included in size. */
  readonly halo?: number
  /** Component indices or selected indices on binding.seriesAxis. */
  readonly channels: readonly number[]
  readonly layout: 'HWC' | 'CHW'
  readonly dtype: 'native' | 'float32'
  readonly sampling: 'nearest' | 'bilinear'
  readonly kind: 'labels' | 'intensity'
  readonly padding:
    | { readonly mode: 'constant'; readonly value: number }
    | { readonly mode: 'edge' }
  /** Per output channel, input * gain + bias. */
  readonly scale?: readonly { readonly gain: number; readonly bias: number }[]
}
export interface PatchLimits {
  readonly maxWorkingBytes?: number
  readonly maxPatches?: number
  readonly concurrency?: number
  /** Explicit decoded tile size and total runtime budget, including in-flight reads. */
  readonly tileCache?: { readonly size: Size; readonly maxBytes: number }
}

function vector(value: Size, name: string, min: number): Size {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    value.some((v) => !Number.isSafeInteger(v) || v < min)
  )
    throw invalidInput(`Invalid patch ${name}`)
  return Object.freeze([value[0], value[1]])
}

function levelMapping(
  base: CoordinateFrame,
  level: CoordinateFrame,
  original: ScientificSpatialReference | undefined,
  overview: ScientificSpatialReference | undefined,
): AffineMatrix | undefined {
  if (original?.pixelToModel || overview?.pixelToModel) {
    // A native overview may have its own origin. Only separable maps in the same
    // reference system can use the axis weight tables below.
    if (
      !original?.pixelToModel ||
      !overview?.pixelToModel ||
      original.pixelInterpretation !== overview.pixelInterpretation ||
      canonicalJson(original.crs) !== canonicalJson(overview.crs) ||
      !base.displayAxes.includes('x') ||
      !base.displayAxes.includes('y')
    )
      return
    let native: AffineMatrix
    try {
      native = thenAffine(overview.pixelToModel, inverseAffine(original.pixelToModel))
    } catch (error) {
      // A singular native map disqualifies this level, but the base pixels remain readable.
      if (error instanceof ImageError && error.code === 'INVALID_INPUT') return
      throw error
    }
    const [a, b, c, d, e, f] = native
    if (b !== 0 || d !== 0) return
    // A point grid stores its first sample at (0,0). Patches use pixel boundaries.
    const center = original.pixelInterpretation === 'pixel-is-point' ? 0.5 : 0
    const tx = c + center * (1 - a),
      ty = f + center * (1 - e)
    return base.displayAxes[0] === 'x' ? [a, 0, tx, 0, e, ty] : [e, 0, ty, 0, a, tx]
  }
  // Calibrated origins refer to sample centers. Uncalibrated index pyramids share outer boundaries.
  const relation = (n: 0 | 1) => {
    const a = base.axes[n],
      b = level.axes[n]
    if (a.coordinates.type === 'linear' && b.coordinates.type === 'linear' && a.unit === b.unit) {
      const step = b.coordinates.step / a.coordinates.step
      return [
        step,
        (b.coordinates.origin - a.coordinates.origin) / a.coordinates.step + (1 - step) / 2,
      ] as const
    }
    if (a.coordinates.type !== 'index' || b.coordinates.type !== 'index') return
    return [a.length / b.length, 0] as const
  }
  const x = relation(0),
    y = relation(1)
  if (x && y) return [x[0], 0, x[1], 0, y[0], y[1]]
}

function covered(count: number, step: number, offset: number, length: number) {
  const first = step * 0.5 + offset,
    last = step * (count - 0.5) + offset
  return first >= 0 && first < length && last >= 0 && last < length
}

function partition(length: number, size: number, halo: number, stride: number) {
  const useful = size - 2 * halo
  if (stride < 1 || stride > useful)
    throw invalidInput('Stride must fit the patch interior without gaps')
  const count = 1 + Math.max(0, Math.ceil((length - useful) / stride))
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(count * stride + size))
    throw limitExceeded('Unsafe patch coordinates')
  return { count, split: Math.floor((useful - stride) / 2) }
}

const owners = new WeakMap<object, ScientificDataset>()
export function requirePatchSource(plan: PatchPlan, dataset: ScientificDataset) {
  if (owners.get(plan) !== dataset)
    throw invalidInput('Patch plan belongs to a different open dataset')
}

export async function planPatches(
  dataset: ScientificDataset,
  input: PatchRequest,
  limits: PatchLimits = {},
) {
  const { descriptor } = dataset
  const { sampleType, components } = descriptor
  if (!descriptor.capabilities.regionReads || sampleType === 'uint64' || sampleType === 'int64')
    throw unsupportedOperation(
      'Patches require bounded numeric region reads with at most 32-bit integers',
    )
  if (input.binding.resolutionLevel !== undefined && input.binding.resolutionLevel !== 0)
    throw invalidInput('Plan patches from the base plane')
  const base = coordinateFrame(descriptor, input.binding)
  if (base.vendorInvalid) throw unsupportedOperation('Vendor-invalid image')
  const { layout, dtype, sampling, kind, halo = 0 } = input
  if (
    !['HWC', 'CHW'].includes(layout) ||
    !['native', 'float32'].includes(dtype) ||
    !['nearest', 'bilinear'].includes(sampling) ||
    !['labels', 'intensity'].includes(kind) ||
    (sampling === 'bilinear' && (kind === 'labels' || dtype !== 'float32')) ||
    (kind === 'labels' && (input.scale !== undefined || dtype !== 'native'))
  )
    throw invalidInput('Labels require native nearest. Bilinear intensities require float32')
  const series = base.series
  if (series && components.length !== 1)
    throw unsupportedOperation('Choose a scalar channel axis or component indices')
  if (
    !Array.isArray(input.channels) ||
    !input.channels.length ||
    input.channels.length > 256 ||
    input.channels.some(
      (c) => !Number.isSafeInteger(c) || c < 0 || c >= (series?.length ?? components.length),
    ) ||
    new Set(input.channels).size !== input.channels.length
  )
    throw invalidInput('Choose distinct valid patch channels')
  const channels: readonly number[] = Object.freeze([...input.channels])
  if (
    input.scale &&
    (dtype !== 'float32' ||
      !Array.isArray(input.scale) ||
      input.scale.length !== channels.length ||
      input.scale.some((s) => !s || !Number.isFinite(s.gain) || !Number.isFinite(s.bias)))
  )
    throw invalidInput('Specify one finite float32 scale per channel')
  const scale = input.scale
    ? Object.freeze(
        input.scale.map((s: { readonly gain: number; readonly bias: number }) =>
          Object.freeze({ gain: s.gain, bias: s.bias }),
        ),
      )
    : null
  const size = vector(input.size, 'size', 1)
  const [w, h] = size
  if (!Number.isSafeInteger(halo) || halo < 0 || 2 * halo >= Math.min(w, h))
    throw invalidInput('Halo leaves no patch interior')
  if (input.overlap !== undefined && input.stride !== undefined)
    throw invalidInput('Choose overlap or stride')
  const overlap = vector(input.overlap ?? [0, 0], 'overlap', 0)
  const stride = vector(
    input.stride ?? [w - 2 * halo - overlap[0], h - 2 * halo - overlap[1]],
    'stride',
    1,
  )
  const ext = normalizeScientificPlaneReadRequest(descriptor, {
    ...(input.extent ?? {}),
    displayAxes: base.displayAxes,
    fixedIndices: series
      ? [...base.fixedIndices, { axisId: series.id, index: 0 }]
      : base.fixedIndices,
    resolutionLevel: 0,
  })
  const extent = Object.freeze({ x: ext.x, y: ext.y, width: ext.width, height: ext.height })
  const spacing = Object.freeze({ ...input.spacing })
  let dx = spacing.x,
    dy = spacing.y
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx <= 0 || dy <= 0)
    throw invalidInput('Choose finite positive spacing')
  if (spacing.unit !== 'pixel') {
    const calibration = physicalAxes(base)
    if (base.axes.some((a) => a.unit !== plainUnit(spacing.unit)))
      throw invalidInput('Patch spacing unit must match both axes')
    dx /= Math.abs(calibration[0])
    dy /= Math.abs(calibration[4])
  }
  // A physical grid that covers exactly ten pixels may divide to 10.000000000000002.
  const cells = (n: number) => Math.ceil(spacing.unit === 'pixel' ? n : pixelBoundary(n))
  const width = cells(extent.width / dx),
    height = cells(extent.height / dy)
  if (!Number.isSafeInteger(width * height) || width * height < 1)
    throw limitExceeded('Unsafe patch output grid')
  // The last partial cell may have a center outside the half-open extent.
  // Keep that cell in the output grid but never use it to supply edge padding.
  const sampleWidth = width - Number((width - 0.5) * dx >= extent.width),
    sampleHeight = height - Number((height - 0.5) * dy >= extent.height)
  if (!sampleWidth || !sampleHeight)
    throw invalidInput('Patch spacing leaves no sample centers inside the extent')
  const gridToBase: AffineMatrix = Object.freeze([dx, 0, extent.x, 0, dy, extent.y])
  inverseAffine(gridToBase)
  let level = base
  let levelToBase: AffineMatrix = [1, 0, 0, 0, 1, 0]
  let gridToLevel = gridToBase
  const original = descriptor.levels[0]?.spatialReference ?? descriptor.spatialReference
  let area = 1
  for (const l of descriptor.levels) {
    if (l.level === 0) continue
    // A coarser Z, time or channel axis cannot address the selected base plane by index.
    if (
      descriptor.axes.some(({ id }) => {
        if (base.displayAxes.includes(id)) return false
        const a = resolveScientificAxisAtResolutionLevel(descriptor, id, 0)
        const b = resolveScientificAxisAtResolutionLevel(descriptor, id, l.level)
        return (
          a.length !== b.length ||
          (a.coordinates !== b.coordinates &&
            canonicalJson(a.coordinates) !== canonicalJson(b.coordinates))
        )
      })
    )
      continue
    if (
      l.axisCoordinates?.some(
        (a) =>
          base.displayAxes.includes(a.axisId) &&
          a.coordinates.type !== 'linear' &&
          a.coordinates.type !== 'index',
      )
    )
      continue
    const candidate = coordinateFrame(descriptor, { ...input.binding, resolutionLevel: l.level })
    const m = levelMapping(base, candidate, original, l.spatialReference)
    if (!m) continue
    const score = Math.abs(m[0] * m[4])
    if (Math.abs(m[0]) <= dx && Math.abs(m[4]) <= dy && score > area) {
      const grid = thenAffine(gridToBase, inverseAffine(m))
      if (
        !covered(sampleWidth, grid[0], grid[2], candidate.width) ||
        !covered(sampleHeight, grid[4], grid[5], candidate.height)
      )
        continue
      area = score
      level = candidate
      levelToBase = m
      gridToLevel = grid
    }
  }
  const columns = partition(width, w, halo, stride[0]),
    rows = partition(height, h, halo, stride[1])
  const count = columns.count * rows.count
  if (
    !Number.isSafeInteger(count) ||
    count > positiveInteger(limits.maxPatches ?? 1000000, 'maxPatches')
  )
    throw limitExceeded('Too many patches')
  const roi = input.roi === undefined ? null : planeRoi(base, input.roi)
  const gridToRoi =
    roi?.coordinateSpace === 'physical' ? thenAffine(gridToBase, physicalAxes(base)) : gridToBase
  const outputType = dtype === 'float32' || sampleType === 'float16' ? 'float32' : sampleType
  const padding = Object.freeze({ ...input.padding })
  if (padding.mode !== 'edge' && (padding.mode !== 'constant' || !Number.isFinite(padding.value)))
    throw invalidInput('Choose edge or finite constant padding')
  if (padding.mode === 'constant') {
    const v = padding.value
    const bits = rasterSampleBytes(outputType) * 8
    const signed = outputType.startsWith('int')
    if (
      outputType === 'float32'
        ? !Number.isFinite(Math.fround(v))
        : outputType !== 'float64' &&
          (!Number.isInteger(v) ||
            v < (signed ? -(2 ** (bits - 1)) : 0) ||
            v >= 2 ** (signed ? bits - 1 : bits))
    )
      throw invalidInput('Padding outside the output dtype')
  }
  const concurrency = positiveInteger(limits.concurrency ?? 1, 'concurrency')
  const maxWorkingBytes = positiveInteger(limits.maxWorkingBytes ?? 67108864, 'maxWorkingBytes')
  const maxReadWidth = Math.min(level.width, Math.ceil(Math.abs(gridToLevel[0]) * (w - 1)) + 3)
  const maxReadHeight = Math.min(level.height, Math.ceil(Math.abs(gridToLevel[4]) * (h - 1)) + 3)
  const readPixels = maxReadWidth * maxReadHeight
  const componentBytes =
    rasterSampleBytes(sampleType === 'float16' ? 'float32' : sampleType) * components.length
  const outputBytes = w * h * (1 + rasterSampleBytes(outputType) * channels.length)
  const sourceBytes = readPixels * componentBytes
  // One incoming tile, one coverage plane, packed support samples and axis weights.
  const perPatch = outputBytes + sourceBytes + readPixels * (1 + 8 * channels.length) + (w + h) * 24
  const tileCache = limits.tileCache
    ? Object.freeze({
        size: vector(limits.tileCache.size, 'cache size', 1),
        maxBytes: positiveInteger(limits.tileCache.maxBytes, 'cache maxBytes'),
      })
    : null
  if (tileCache) {
    const pixels = tileCache.size[0] * tileCache.size[1]
    if (
      !Number.isSafeInteger(pixels) ||
      pixels * (componentBytes * 2 + 1) * concurrency > tileCache.maxBytes
    )
      throw limitExceeded(
        'Cache budget must fit a decoded tile and its conversion per concurrent read',
      )
  }
  const workingBytes = concurrency * perPatch + (tileCache?.maxBytes ?? 0)
  if (
    concurrency > 8 ||
    !Number.isSafeInteger(workingBytes) ||
    workingBytes > maxWorkingBytes ||
    workingBytes > 2147483647
  )
    throw limitExceeded('Patch working set exceeds budget')
  const request = Object.freeze({
    sampleType,
    components,
    base,
    level,
    extent,
    roi,
    spacing,
    size,
    halo,
    stride,
    channels,
    layout,
    dtype,
    sampling,
    kind,
    padding,
    scale,
    outputType,
  })
  const spatialNoData =
    descriptor.levels.find((l) => l.level === level.resolutionLevel)?.spatialReference?.noData ??
    descriptor.spatialReference?.noData
  const id = await hashCanonicalJson('purejsimage.patch-plan.v1', {
    ...request,
    ...(level.resolutionLevel ? { levelToBase } : {}),
    ...(spatialNoData ? { spatialNoData } : {}),
    ...(descriptor.noDataValue === undefined
      ? {}
      : { noDataValue: String(descriptor.noDataValue) }),
    ...(descriptor.otherNoDataValues ? { otherNoDataValues: descriptor.otherNoDataValues } : {}),
    ...(descriptor.validRange ? { validRange: descriptor.validRange } : {}),
    components: components.map(({ id, kind, unit }) => ({
      id,
      kind,
      ...(unit === undefined ? {} : { unit }),
    })),
  })
  const shape = Object.freeze(layout === 'HWC' ? [h, w, channels.length] : [channels.length, h, w])
  function geometry(index: number) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= count)
      throw invalidInput('Patch index outside plan')
    const col = index % columns.count,
      row = Math.floor(index / columns.count)
    const x = col * stride[0] - halo,
      y = row * stride[1] - halo
    const left = halo + (col === 0 ? 0 : columns.split),
      top = halo + (row === 0 ? 0 : rows.split)
    const right = col === columns.count - 1 ? width - x : halo + stride[0] + columns.split
    const bottom = row === rows.count - 1 ? height - y : halo + stride[1] + rows.split
    const core = { x: left, y: top, width: right - left, height: bottom - top }
    const shift: AffineMatrix = [1, 0, x, 0, 1, y]
    const toBase = thenAffine(shift, gridToBase)
    return {
      index,
      id: `${id}/${index}`,
      x,
      y,
      core,
      halo,
      shape,
      toBase,
      fromBase: inverseAffine(toBase),
      toLevel: thenAffine(shift, gridToLevel),
    }
  }
  const plan = Object.freeze({
    schemaVersion: 1 as const,
    id,
    request,
    count,
    width,
    height,
    sampleWidth,
    sampleHeight,
    columns: columns.count,
    rows: rows.count,
    gridToBase,
    gridToLevel,
    gridToRoi,
    levelToBase: Object.freeze(levelToBase),
    concurrency,
    tileCache,
    workingBytes,
    outputBytes,
    sourceBytes,
    geometry,
  })
  owners.set(plan, dataset)
  return plan
}
export type PatchPlan = Awaited<ReturnType<typeof planPatches>>
export type PatchGeometry = ReturnType<PatchPlan['geometry']>
