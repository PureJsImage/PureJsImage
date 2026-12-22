import assert from 'node:assert/strict'
import type { AnalysisGraphNode, AnalysisValueReference } from '../../src/analysis/graph.ts'
import {
  type AnalysisGraph,
  analysisConnectedComponentsOperationId,
  analysisCropOperationId,
  analysisGaussianBlurOperationId,
  analysisHistogramOperationId,
  analysisLineProfileOperationId,
  analysisProjectionOperationId,
  analysisResampleOperationId,
  analysisSelectResolutionLevelOperationId,
  analysisSliceOperationId,
  analysisStatisticsOperationId,
  analysisThresholdOperationId,
  createAnalysisController,
  createBuiltInAnalysisBundle,
  type Roi,
  scientificDatasetCharacteristics,
  scientificDatasetValueTypeId,
} from '../../src/analysis/index.ts'
import {
  type NumericTableColumn,
  type TableResult,
  validateAnalysisResult,
} from '../../src/analysis/results.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { axis, type Operation, type Plane, samples } from './check-operation.ts'

const ids = {
  crop: analysisCropOperationId,
  blur: analysisGaussianBlurOperationId,
  threshold: analysisThresholdOperationId,
  components: analysisConnectedComponentsOperationId,
  statistics: analysisStatisticsOperationId,
  histogram: analysisHistogramOperationId,
  profile: analysisLineProfileOperationId,
  slice: analysisSliceOperationId,
  projection: analysisProjectionOperationId,
  resample: analysisResampleOperationId,
}

type Name = keyof typeof ids
const crop = (input: Plane) => ({ x: 1, y: 0, width: input.width - 1, height: input.height })
const resize = (input: Plane) => ({ width: input.width + 1, height: input.height + 1 })

function parameters(
  name: Name,
  input: Plane,
  percentileMaxSamples?: number,
): AnalysisGraphNode['parameters'] {
  const { displayAxes, fixedIndices } = input
  const plane = { displayAxes, fixedIndices }
  switch (name) {
    case 'crop':
      return { displayAxes, ...crop(input) }
    case 'blur':
      return { ...plane, sigma: 0.5 }
    case 'threshold':
      return { mode: 'greater-than', threshold: 1 }
    case 'components':
      return { ...plane, component: 0, connectivity: 8 }
    case 'statistics':
      return {
        ...plane,
        component: 0,
        percentiles: percentileMaxSamples ? [50] : [],
        percentileMaxSamples: percentileMaxSamples ?? 256,
        emptyPolicy: 'nan',
      }
    case 'histogram':
      return { ...plane, component: 0, bins: 4 }
    case 'profile':
      return {
        ...plane,
        component: 0,
        components: [0],
        interpolation: 'nearest',
        spacing: 1,
        spacingSpace: 'pixel',
        maxSamples: 32,
        outside: 'error',
        invalidPolicy: 'nan',
      }
    case 'slice':
      return plane
    case 'projection': {
      const reduction = fixedIndices[0]
      if (!reduction) throw Error('Missing projection axis')
      return {
        displayAxes,
        fixedIndices: fixedIndices.slice(1),
        reductionAxis: reduction.axisId,
        mode: 'max',
        invalidPolicy: 'ignore',
      }
    }
    case 'resample':
      return { ...plane, ...resize(input), kernel: 'nearest' }
  }
}

function graph(name: Name, input: Plane, roi?: Roi, percentileMaxSamples?: number): AnalysisGraph {
  const { dataset, displayAxes, width, height } = input
  const nodes: AnalysisGraphNode[] = []
  let source: AnalysisValueReference = { kind: 'input', input: 'source' }
  function add(
    id: string,
    operation: string,
    parameters: AnalysisGraphNode['parameters'],
    line?: Roi,
  ) {
    nodes.push({
      id,
      operation: { id: operation, version: 1 },
      parameters,
      inputs: [
        { port: 'dataset', source },
        ...(line ? [{ port: 'roi', source: { kind: 'input' as const, input: 'line' } }] : []),
      ],
    })
    source = { kind: 'node', nodeId: id, output: 'dataset' }
  }
  if (dataset.descriptor.levels.length > 1)
    add('level', analysisSelectResolutionLevelOperationId, { level: 0 })
  if (
    width !== axis(dataset, displayAxes[0]).length ||
    height !== axis(dataset, displayAxes[1]).length
  )
    add('window', analysisCropOperationId, { displayAxes, x: 0, y: 0, width, height })
  add('test', ids[name], parameters(name, input, percentileMaxSamples), roi)
  const outputs =
    name === 'components'
      ? ['labels', 'objects']
      : ['statistics', 'histogram', 'profile'].includes(name)
        ? [name]
        : ['dataset']
  return {
    schemaVersion: 1,
    inputs: [
      { name: 'source', valueType: { id: scientificDatasetValueTypeId, version: 1 } },
      ...(roi ? [{ name: 'line', valueType: { id: 'purejsimage.roi', version: 1 } }] : []),
    ],
    nodes,
    outputs: outputs.map((output) => ({
      name: output,
      source: { kind: 'node', nodeId: 'test', output },
    })),
  }
}

function isDataset(value: unknown): value is ScientificDataset {
  return (
    typeof value === 'object' &&
    value !== null &&
    'descriptor' in value &&
    typeof value.descriptor === 'object' &&
    value.descriptor !== null &&
    'readPlane' in value &&
    typeof value.readPlane === 'function'
  )
}

function checkGeometry(name: Name, input: Plane, result: ScientificDataset) {
  const { dataset, displayAxes } = input
  const defects: string[] = []
  const target = name === 'crop' ? crop(input) : name === 'resample' ? resize(input) : input
  for (const [index, id] of displayAxes.entries()) {
    const before = axis(dataset, id)
    const after = axis(result, id)
    const size = index === 0 ? target.width : target.height
    const scale = (index === 0 ? input.width : input.height) / size
    const start = name === 'crop' && index === 0 ? 1 : 0
    assert.equal(after.length, size)
    // Moved index positions are sample numbers. A unit there would claim a false distance.
    const numbered = before.coordinates.type === 'index' && after.coordinates.type !== 'index'
    assert.equal(after.unit, numbered ? undefined : before.unit)
    const a = before.coordinates,
      b = after.coordinates
    for (let i = 0; i < size; i++) {
      const position = name === 'resample' ? (i + 0.5) * scale - 0.5 : i + start
      const expected =
        a.type === 'index'
          ? position
          : a.type === 'linear'
            ? a.origin + a.step * position
            : a.values[Math.round(position)]
      const actual =
        b.type === 'index' ? i : b.type === 'linear' ? b.origin + b.step * i : b.values[i]
      if (
        typeof expected === 'number' &&
        typeof actual === 'number' &&
        Math.abs(expected - actual) <= 1e-12 * Math.max(Math.abs(expected), Math.abs(actual), 1e-20)
      )
        continue
      if (expected !== actual) {
        defects.push('index')
        break
      }
    }
  }
  if (name !== 'threshold' && name !== 'components') {
    // A channel can have a unit of its own. It moves to the samples when the result drops the axis,
    // unless a projection joins channels of different units.
    const { axes, components } = dataset.descriptor
    const [channel] = input.fixedIndices.flatMap(({ axisId, index }) => {
      const axis = axes.find(({ id }) => id === axisId)
      const kept = result.descriptor.axes.some(({ id }) => id === axisId)
      return axis?.kind === 'channel' && !kept && name !== 'projection'
        ? [axis.entries?.[index]?.unit]
        : []
    })
    const units = components.map((c) => c.unit ?? channel)
    assert.deepEqual(
      result.descriptor.components.map((c) => c.unit),
      name === 'blur' ? units.slice(0, 1) : units,
    )
  }
  const geo = dataset.descriptor.spatialReference
  if (geo?.pixelToModel) {
    const [a, b, c, d, e, f] = geo.pixelToModel
    const sx = name === 'resample' ? input.width / target.width : 1,
      sy = name === 'resample' ? input.height / target.height : 1
    const dx = name === 'crop' ? 1 : geo.pixelInterpretation === 'pixel-is-point' ? (sx - 1) / 2 : 0
    const dy = geo.pixelInterpretation === 'pixel-is-point' ? (sy - 1) / 2 : 0
    const expected = [a * sx, b * sy, c + a * dx + b * dy, d * sx, e * sy, f + d * dx + e * dy]
    const actual = result.descriptor.spatialReference
    if (!actual?.pixelToModel) defects.push('map')
    else {
      assert.deepEqual(actual.crs, geo.crs)
      if (expected.some((v, i) => v !== actual.pixelToModel?.[i])) defects.push('origin')
    }
  }
  return [...new Set(defects)]
}

function column(table: TableResult, name: string, unit: string): NumericTableColumn {
  const col = table.columns.find((c) => c.name === name)
  assert(col?.kind === 'numeric')
  assert.equal(col.unit, unit)
  return col
}

function centroids(result: TableResult, input: Plane) {
  const [x, y] = input.displayAxes.map((id) => axis(input.dataset, id))
  for (const [i, key] of ['X', 'Y'].entries()) {
    const col = column(result, `centroid${key}`, 'pixel')
    const a = i === 0 ? x : y
    assert(a)
    const coords = a.coordinates
    const calibrated =
      x?.unit !== undefined &&
      x.unit === y?.unit &&
      x.coordinates.type === 'linear' &&
      y.coordinates.type === 'linear'
    const physical =
      calibrated && a.unit && coords.type === 'linear'
        ? column(result, `physicalCentroid${key}`, a.unit)
        : undefined
    for (let row = 0; row < result.rowCount; row++) {
      const p = Number(col.values[row])
      assert(p >= 0.5 && p <= (i === 0 ? input.width : input.height) - 0.5)
      if (physical && coords.type === 'linear')
        assert.equal(physical.values[row], coords.origin + (p - 0.5) * coords.step)
    }
  }
}

function checkResult(value: unknown, input: Plane, defects: string[]) {
  const result = validateAnalysisResult(value)
  const unit = input.dataset.descriptor.components[0]?.unit
  switch (result.kind) {
    case 'collection': {
      const mean = result.results.find((r) => r.name === 'mean')?.result
      assert(mean?.kind === 'scalar')
      assert.equal(mean.unit, unit)
      const count = result.results.find((r) => r.name === 'count')?.result
      assert(count?.kind === 'scalar' && count.value === input.width * input.height)
      const maximum = result.results.find((r) => r.name === 'maximum')?.result
      assert(maximum?.kind === 'scalar')
      if (input.missing && maximum.value === input.missing.marker) defects.push('nodata')
      break
    }
    case 'histogram':
      assert.equal(result.unit, unit)
      assert.equal(result.counts.length, 4)
      if (input.missing && result.binEdges.at(-1) === input.missing.marker) defects.push('nodata')
      break
    case 'profile':
      assert.equal(result.series[0]?.unit, unit)
      assert.deepEqual(
        [...result.axis.values],
        Array.from({ length: input.width }, (_, i) => i),
      )
      break
    case 'table':
      centroids(result, input)
      break
    default:
      throw Error('Unexpected output')
  }
  return structuredClone(result)
}

// Statistics promises 1e-12 tolerance but advertises a global row-major reduction.
// Only allow roundoff in those two scalar fields. Keep exact drift visible in the matrix.
function statisticsComparison(tiled: unknown, whole: unknown) {
  function collection(output: unknown) {
    assert(Array.isArray(output) && output.length === 1)
    const result = validateAnalysisResult(output[0])
    assert(result.kind === 'collection')
    return result
  }
  const a = collection(tiled),
    b = collection(whole)
  const results = a.results.map((entry, index) => {
    if (entry.name !== 'mean' && entry.name !== 'populationStandardDeviation') return entry
    const other = b.results[index]?.result
    assert(entry.result.kind === 'scalar' && other?.kind === 'scalar')
    const value = other.value
    assert(
      Object.is(entry.result.value, value) ||
        Math.abs(entry.result.value - value) <= 1e-12 * (1 + Math.abs(value)),
    )
    return { ...entry, result: { ...entry.result, value } }
  })
  assert.deepEqual({ ...a, results }, b)
  return 'round'
}

export function analysisOperation(name: Name, percentileMaxSamples?: number): Operation {
  return {
    name,
    ...(name === 'statistics' ? { compare: statisticsComparison } : {}),
    refuse: (input) => (name === 'projection' && !input.fixedIndices.length ? '2D' : undefined),
    async run(input, runtime, tileSize) {
      const { dataset, displayAxes, fixedIndices, width } = input
      const roi: Roi | undefined =
        name === 'profile'
          ? {
              schemaVersion: 1,
              id: 'row',
              axisIds: displayAxes,
              fixedIndices,
              coordinateSpace: 'pixel',
              geometry: {
                kind: 'line-segment',
                start: { x: 0.5, y: 0.5 },
                end: { x: width - 0.5, y: 0.5 },
              },
            }
          : undefined
      const controller = createAnalysisController({
        ...createBuiltInAnalysisBundle({
          descriptor: dataset.descriptor,
          runtime,
          tileWidth: tileSize,
          tileHeight: tileSize,
        }),
        library: { version: '1', buildFingerprint: 'every-format' },
      })
      const plan = await controller.planGraph(graph(name, input, roi, percentileMaxSamples), {
        bindings: {
          source: {
            value: dataset,
            identity: {
              kind: 'application-defined',
              namespace: 'tests.every-format',
              value: 'fixture',
            },
            characteristics: scientificDatasetCharacteristics(dataset),
          },
          ...(roi ? { line: { value: roi } } : {}),
        },
        policy: {
          mode: 'pinned',
          providerId: 'purejsimage.analysis.reference',
          providerVersion: 1,
        },
      })
      const execution = await controller.executeGraph(plan).result
      try {
        const output: unknown[] = []
        const defects: string[] = []
        for (const [key, value] of execution.outputs) {
          if (key === 'dataset' || key === 'labels') {
            assert(isDataset(value))
            const fixed = fixedIndices.filter((i) =>
              value.descriptor.axes.some((a) => a.id === i.axisId),
            )
            const data = await samples(value, displayAxes, fixed, tileSize)
            defects.push(...checkGeometry(name, input, value))
            if (input.missing) {
              const { x, y, maximum } = input.missing
              if (name === 'blur' && data.some((v) => v > maximum)) defects.push('nodata')
              if (name === 'components' && data[y * width + x] !== 0) defects.push('nodata')
            }
            output.push({ data, descriptor: value.descriptor })
          } else output.push(checkResult(value, input, defects))
        }
        assert.equal(output.length, name === 'components' ? 2 : 1)
        return { output, defects }
      } finally {
        await execution.release()
      }
    },
  }
}
export const analysisOperations = Object.keys(ids)
  .filter((key): key is Name => Object.hasOwn(ids, key))
  .map((name) => analysisOperation(name))
