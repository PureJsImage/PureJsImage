import { describe, expect, it } from 'vitest'
import {
  type AnalysisExecutionResult,
  type AnalysisGraphNode,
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
  scientificDatasetCharacteristics,
  scientificDatasetValueTypeId,
} from '../src/analysis/index.ts'
import type { AnalysisResult } from '../src/analysis/results.ts'
import { validateAnalysisResult } from '../src/analysis/results.ts'
import { createTileRuntime } from '../src/analysis/runtime.ts'
import type { RasterSampleType } from '../src/raster.ts'
import { rasterSampleBytes } from '../src/raster.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificAffineTransform,
  ScientificAxisDescriptor,
  ScientificDataset,
  ScientificDatasetDescriptor,
  ScientificSpatialReference,
} from '../src/scientific/dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
} from '../src/scientific/dataset.ts'
import { writeRasterSample } from '../src/scientific/samples.ts'
import { samples } from './support/check-operation.ts'

type Value = number | bigint
type Parameters = AnalysisGraphNode['parameters']

const indexAxis = (id: string, length: number, unit?: string): ScientificAxisDescriptor => ({
  id,
  kind: 'space',
  length,
  coordinates: { type: 'index' },
  ...(unit === undefined ? {} : { unit }),
})

const memoryDataset = (options: {
  readonly axes: readonly ScientificAxisDescriptor[]
  readonly value: (index: Readonly<Record<string, number>>, component: number) => Value
  readonly sampleType?: RasterSampleType
  readonly components?: number
  readonly planar?: boolean
  readonly noDataValue?: number
  readonly noDataRange?: readonly [number, number]
  readonly spatialReference?: ScientificSpatialReference
}): ScientificDataset => {
  const sampleType = options.sampleType ?? 'float32'
  const channels = options.components ?? 1
  const planar = options.planar ?? false
  const input: ScientificDatasetDescriptor = {
    schemaVersion: 1,
    axes: options.axes,
    sampleType,
    components: Array.from({ length: channels }, (_, index) => ({
      id: `c${index}`,
      kind: 'scalar' as const,
    })),
    ...(options.noDataValue === undefined ? {} : { noDataValue: options.noDataValue }),
    ...(options.noDataRange === undefined ? {} : { noDataRange: options.noDataRange }),
    ...(options.spatialReference === undefined
      ? {}
      : { spatialReference: options.spatialReference }),
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
    },
  }
  const descriptor = normalizeScientificDatasetDescriptor(input)
  const bytes = rasterSampleBytes(sampleType)
  return {
    descriptor,
    async *readPlane(request) {
      const plane = normalizeScientificPlaneReadRequest(descriptor, request)
      // Emit separate rows so an operation has to merge them.
      for (let y = plane.y; y < plane.y + plane.height; y += 1) {
        const stride = plane.width * bytes * (planar ? 1 : channels)
        const data = new Uint8Array(plane.width * bytes * channels)
        const view = new DataView(data.buffer)
        for (let x = 0; x < plane.width; x += 1) {
          const index = Object.fromEntries([
            ...plane.fixedIndices.map((entry) => [entry.axisId, entry.index] as const),
            [plane.displayAxes[0], plane.x + x] as const,
            [plane.displayAxes[1], y] as const,
          ])
          for (let component = 0; component < channels; component += 1) {
            const offset = planar
              ? component * stride + x * bytes
              : (x * channels + component) * bytes
            const value = options.value(index, component)
            if (sampleType === 'int64') view.setBigInt64(offset, BigInt(value))
            else if (sampleType === 'uint64') view.setBigUint64(offset, BigInt(value))
            else writeRasterSample(view, offset, sampleType, Number(value))
          }
        }
        yield {
          x: plane.x,
          y,
          width: plane.width,
          height: 1,
          stride,
          format: { sampleType, channels, planar },
          data,
          ...(planar ? { planeStride: stride } : {}),
        }
      }
    },
  }
}

const isDataset = (value: unknown): value is ScientificDataset =>
  typeof value === 'object' && value !== null && 'descriptor' in value && 'readPlane' in value

interface Step {
  readonly operation: string
  readonly parameters: Parameters
}

/** Run operations one after another and return the outputs of the last one. */
const run = async <Output>(
  source: ScientificDataset,
  steps: readonly Step[],
  read: (outputs: AnalysisExecutionResult['outputs']) => Promise<Output> | Output,
  tileSize = 2,
): Promise<Output> => {
  const runtime = createTileRuntime()
  const controller = createAnalysisController({
    ...createBuiltInAnalysisBundle({
      descriptor: source.descriptor,
      runtime,
      tileWidth: tileSize,
      tileHeight: tileSize,
    }),
    library: { version: '1', buildFingerprint: 'derived-datasets' },
  })
  const profile = steps.at(-1)?.operation === analysisLineProfileOperationId
  const nodes = steps.map(
    ({ operation, parameters }, index): AnalysisGraphNode => ({
      id: `step-${index}`,
      operation: { id: operation, version: 1 },
      parameters,
      inputs: [
        {
          port: 'dataset',
          source:
            index === 0
              ? { kind: 'input', input: 'source' }
              : { kind: 'node', nodeId: `step-${index - 1}`, output: 'dataset' },
        },
        ...(profile && index === steps.length - 1
          ? [{ port: 'roi', source: { kind: 'input' as const, input: 'line' } }]
          : []),
      ],
    }),
  )
  const last = steps.at(-1)?.operation
  const outputs =
    last === analysisConnectedComponentsOperationId
      ? ['labels', 'objects']
      : last === analysisStatisticsOperationId
        ? ['statistics']
        : last === analysisHistogramOperationId
          ? ['histogram']
          : profile
            ? ['profile']
            : ['dataset']
  const width = source.descriptor.axes[0]?.length ?? 1
  try {
    const plan = await controller.planGraph(
      {
        schemaVersion: 1,
        inputs: [
          { name: 'source', valueType: { id: scientificDatasetValueTypeId, version: 1 } },
          ...(profile ? [{ name: 'line', valueType: { id: 'purejsimage.roi', version: 1 } }] : []),
        ],
        nodes,
        outputs: outputs.map((name) => ({
          name,
          source: { kind: 'node', nodeId: `step-${steps.length - 1}`, output: name },
        })),
      },
      {
        bindings: {
          source: {
            value: source,
            identity: { kind: 'application-defined', namespace: 'tests.derived', value: 'source' },
            characteristics: scientificDatasetCharacteristics(source),
          },
          ...(profile
            ? {
                line: {
                  value: {
                    schemaVersion: 1,
                    id: 'row',
                    axisIds: ['x', 'y'],
                    fixedIndices: [],
                    coordinateSpace: 'pixel',
                    geometry: {
                      kind: 'line-segment',
                      start: { x: 0.5, y: 0.5 },
                      end: { x: width - 0.5, y: 0.5 },
                    },
                  },
                },
              }
            : {}),
        },
      },
    )
    const execution = await controller.executeGraph(plan).result
    try {
      return await read(execution.outputs)
    } finally {
      await execution.release()
    }
  } finally {
    await runtime.dispose()
  }
}

const datasetFrom = (outputs: AnalysisExecutionResult['outputs'], name = 'dataset') => {
  const value = outputs.get(name)
  if (!isDataset(value)) throw new Error(`Missing ${name}`)
  return value
}

const describeOutput = (source: ScientificDataset, ...steps: readonly Step[]) =>
  run(
    source,
    steps,
    (outputs): NormalizedScientificDatasetDescriptor =>
      datasetFrom(outputs, outputs.has('labels') ? 'labels' : 'dataset').descriptor,
  )

const values = (source: ScientificDataset, ...steps: readonly Step[]) =>
  run(source, steps, (outputs) =>
    samples(datasetFrom(outputs, outputs.has('labels') ? 'labels' : 'dataset'), ['x', 'y'], [], 2),
  )

const result = (source: ScientificDataset, steps: readonly Step[], name: string, tileSize = 2) =>
  run(
    source,
    steps,
    (outputs): AnalysisResult => validateAnalysisResult(outputs.get(name)),
    tileSize,
  )

const statistic = (collection: AnalysisResult, name: string): number => {
  if (collection.kind !== 'collection') throw new Error('Expected statistics')
  const entry = collection.results.find((candidate) => candidate.name === name)?.result
  if (entry?.kind !== 'scalar') throw new Error(`Missing ${name}`)
  return entry.value
}

const plane = { displayAxes: ['x', 'y'], fixedIndices: [] }
const statistics = (extra: Readonly<Record<string, number | readonly number[]>> = {}): Step => ({
  operation: analysisStatisticsOperationId,
  parameters: {
    ...plane,
    component: 0,
    percentiles: [],
    percentileMaxSamples: 256,
    emptyPolicy: 'nan',
    ...extra,
  },
})
const blur: Step = {
  operation: analysisGaussianBlurOperationId,
  parameters: { ...plane, sigma: 0.5, invalidPolicy: 'ignore' },
}
const threshold: Step = {
  operation: analysisThresholdOperationId,
  parameters: { mode: 'greater-than', threshold: 0 },
}
const components: Step = {
  operation: analysisConnectedComponentsOperationId,
  parameters: { ...plane, component: 0, connectivity: 4 },
}

const apply = (
  [a, b, c, d, e, f]: ScientificAffineTransform,
  x: number,
  y: number,
): readonly [number, number] => [a * x + b * y + c, d * x + e * y + f]

const expectClose = (actual: readonly number[], expected: readonly number[]) => {
  expect(actual.length).toBe(expected.length)
  for (const [index, value] of expected.entries()) expect(actual[index]).toBeCloseTo(value, 9)
}

// A rotated and sheared transform, so a mistake in either axis or either term is visible.
const rotated: ScientificAffineTransform = [2, 0.5, 10, -0.25, -3, 20]
const determinant = 2 * -3 - 0.5 * -0.25
const rotatedInverse: ScientificAffineTransform = [
  -3 / determinant,
  -0.5 / determinant,
  (0.5 * 20 + 3 * 10) / determinant,
  0.25 / determinant,
  2 / determinant,
  (-0.25 * 10 - 2 * 20) / determinant,
]

const cornerBounds = (transform: ScientificAffineTransform, width: number, height: number) => {
  const corners = [
    apply(transform, 0, 0),
    apply(transform, width, 0),
    apply(transform, 0, height),
    apply(transform, width, height),
  ]
  const xs = corners.map(([x]) => x)
  const ys = corners.map(([, y]) => y)
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  }
}

const mapSource = (
  pixelInterpretation: ScientificSpatialReference['pixelInterpretation'],
  inset = 0,
) =>
  memoryDataset({
    axes: [indexAxis('x', 6), indexAxis('y', 4), { ...indexAxis('z', 3), kind: 'other' }],
    sampleType: 'uint8',
    value: ({ x = 0, y = 0 }) => x + y * 10,
    spatialReference: {
      crs: { kind: 'projected', authority: 'EPSG', code: 32_618 },
      pixelInterpretation,
      pixelToModel: rotated,
      modelToPixel: rotatedInverse,
      bounds: cornerBounds(rotated, 6 - inset, 4 - inset),
      noData: { kind: 'scalar', value: 255 },
    },
  })

const mapCases = (['pixel-is-area', 'pixel-is-point', 'unspecified'] as const).flatMap(
  (pixelInterpretation) =>
    (
      [
        ['x', 'y'],
        ['y', 'x'],
      ] as const
    ).map((displayAxes) => ({ pixelInterpretation, displayAxes })),
)

/** Every output sample must keep the map position of the source position it represents. */
const expectSamplePositions = (
  descriptor: NormalizedScientificDatasetDescriptor,
  pixelInterpretation: ScientificSpatialReference['pixelInterpretation'],
  sourcePosition: (axisId: string, index: number) => number,
) => {
  const reference = descriptor.spatialReference
  if (reference?.pixelToModel === undefined || reference.modelToPixel === undefined)
    throw new Error('Missing transform')
  expect(descriptor.levels[0]?.spatialReference).toBeUndefined()
  expect(reference.crs).toEqual({ kind: 'projected', authority: 'EPSG', code: 32_618 })
  const center = pixelInterpretation === 'pixel-is-point' ? 0 : 0.5
  const length = (id: string) => descriptor.axes.find((axis) => axis.id === id)?.length ?? 0
  for (let y = 0; y < length('y'); y += 1) {
    for (let x = 0; x < length('x'); x += 1) {
      const world = apply(reference.pixelToModel, x + center, y + center)
      expectClose(
        world,
        apply(rotated, sourcePosition('x', x) + center, sourcePosition('y', y) + center),
      )
      expectClose(apply(reference.modelToPixel, ...world), [x + center, y + center])
    }
  }
}

describe('map coordinates of derived datasets', () => {
  it.each(mapCases)(
    'moves the transform, inverse and bounds with a $pixelInterpretation crop on $displayAxes',
    async ({ pixelInterpretation, displayAxes }) => {
      const start: Readonly<Record<string, number>> = { x: 2, y: 1 }
      const [first, second] = displayAxes
      const descriptor = await describeOutput(mapSource(pixelInterpretation), {
        operation: analysisCropOperationId,
        parameters: {
          displayAxes,
          x: start[first] ?? 0,
          y: start[second] ?? 0,
          width: 3,
          height: 2,
        },
      })
      const [width, height] = first === 'x' ? [3, 2] : [2, 3]
      expectSamplePositions(
        descriptor,
        pixelInterpretation,
        (id, index) => index + (start[id] ?? 0),
      )
      const transform = descriptor.spatialReference?.pixelToModel ?? rotated
      expect(descriptor.spatialReference?.bounds).toEqual(cornerBounds(transform, width, height))
      expect(descriptor.spatialReference?.noData).toEqual({ kind: 'scalar', value: 255 })
    },
  )

  it.each(mapCases)(
    'scales the transform with a $pixelInterpretation resample on $displayAxes',
    async ({ pixelInterpretation, displayAxes }) => {
      const length: Readonly<Record<string, number>> = { x: 4, y: 8 }
      const [first, second] = displayAxes
      const descriptor = await describeOutput(mapSource(pixelInterpretation), {
        operation: analysisResampleOperationId,
        parameters: {
          displayAxes,
          fixedIndices: [{ axisId: 'z', index: 0 }],
          width: length[first] ?? 0,
          height: length[second] ?? 0,
          kernel: 'nearest',
        },
      })
      expectSamplePositions(descriptor, pixelInterpretation, (id, index) =>
        id === 'x' ? (index + 0.5) * (6 / 4) - 0.5 : (index + 0.5) * (4 / 8) - 0.5,
      )
      // A resample covers the same ground, whatever the size of its pixels.
      expect(descriptor.spatialReference?.bounds).toEqual(cornerBounds(rotated, 6, 4))
    },
  )

  it('keeps point bounds that join the outer sample centers', async () => {
    const step = (width: number, height: number): Step => ({
      operation: analysisCropOperationId,
      parameters: { displayAxes: ['x', 'y'], x: 6 - width, y: 4 - height, width, height },
    })
    const cropped = await describeOutput(mapSource('pixel-is-point', 1), step(3, 2))
    const transform = cropped.spatialReference?.pixelToModel ?? rotated
    expect(cropped.spatialReference?.bounds).toEqual(cornerBounds(transform, 2, 1))
    const whole = mapSource('pixel-is-point', 1)
    expect((await describeOutput(whole, step(6, 4))).spatialReference).toEqual(
      whole.descriptor.spatialReference,
    )
  })

  it('moves only the map axis of a crop across map and stack positions', async () => {
    const descriptor = await describeOutput(mapSource('pixel-is-area'), {
      operation: analysisCropOperationId,
      parameters: { displayAxes: ['z', 'x'], x: 1, y: 2, width: 2, height: 3 },
    })
    expectSamplePositions(descriptor, 'pixel-is-area', (id, index) => index + (id === 'x' ? 2 : 0))
  })

  it.each([
    { name: 'slice', operation: analysisSliceOperationId, extra: {}, marker: true },
    {
      name: 'projection',
      operation: analysisProjectionOperationId,
      extra: { fixedIndices: [], reductionAxis: 'z', mode: 'max', invalidPolicy: 'ignore' },
      marker: true,
    },
    {
      name: 'blur',
      operation: analysisGaussianBlurOperationId,
      extra: { sigma: 1 },
      marker: false,
    },
    {
      name: 'labels',
      operation: analysisConnectedComponentsOperationId,
      extra: { component: 0, connectivity: 8 },
      marker: false,
    },
  ])('keeps the transform of a transposed $name', async ({ operation, extra, marker }) => {
    const source = mapSource('pixel-is-point')
    const { noData, ...geometry } = source.descriptor.spatialReference ?? {}
    const descriptor = await describeOutput(source, {
      operation,
      parameters: { displayAxes: ['y', 'x'], fixedIndices: [{ axisId: 'z', index: 1 }], ...extra },
    })
    expect(descriptor.axes.map(({ id }) => id)).toEqual(['y', 'x'])
    expect(descriptor.spatialReference).toEqual(marker ? { ...geometry, noData } : geometry)
  })

  it.each(['pixel-is-area', 'pixel-is-point', 'unspecified'] as const)(
    'scales the %s transform for a selected level that declares none',
    async (pixelInterpretation) => {
      const base = mapSource(pixelInterpretation)
      const source: ScientificDataset = {
        ...base,
        descriptor: normalizeScientificDatasetDescriptor({
          ...base.descriptor,
          levels: [
            [0, 6, 4],
            [1, 2, 2],
          ].map(([level, x, y]) => ({
            level,
            axisLengths: [
              { axisId: 'x', length: x },
              { axisId: 'y', length: y },
              { axisId: 'z', length: 3 },
            ],
          })),
          capabilities: { ...base.descriptor.capabilities, resolutionLevels: true },
        }),
      }
      const descriptor = await describeOutput(source, {
        operation: analysisSelectResolutionLevelOperationId,
        parameters: { level: 1 },
      })
      expect(descriptor.axes.map(({ length }) => length)).toEqual([2, 2, 3])
      expectSamplePositions(
        descriptor,
        pixelInterpretation,
        (id, index) => (index + 0.5) * (id === 'x' ? 3 : 2) - 0.5,
      )
      expect(descriptor.spatialReference?.noData).toEqual({ kind: 'scalar', value: 255 })
    },
  )

  it('drops the transform when a slice or projection removes a map axis', async () => {
    const source = mapSource('pixel-is-area')
    const sliced = await describeOutput(source, {
      operation: analysisSliceOperationId,
      parameters: { displayAxes: ['x', 'z'], fixedIndices: [{ axisId: 'y', index: 1 }] },
    })
    // The marker still describes the samples. The position does not.
    expect(sliced.spatialReference).toEqual({
      crs: source.descriptor.spatialReference?.crs,
      pixelInterpretation: 'pixel-is-area',
      noData: { kind: 'scalar', value: 255 },
    })
    const projected = await describeOutput(source, {
      operation: analysisProjectionOperationId,
      parameters: {
        displayAxes: ['x', 'z'],
        fixedIndices: [],
        reductionAxis: 'y',
        mode: 'mean',
        invalidPolicy: 'ignore',
      },
    })
    expect(projected.spatialReference).toBeUndefined()
  })

  it('finds longitude and latitude in either storage order', async () => {
    const spatialReference: ScientificSpatialReference = {
      crs: { kind: 'geographic' },
      pixelInterpretation: 'pixel-is-point',
      pixelToModel: [2, 0, 10, 0, -1, 50],
    }
    for (const ids of [
      ['latitude', 'longitude'],
      ['lon', 'lat'],
    ] as const) {
      const cropped = await describeOutput(
        memoryDataset({
          axes: ids.map((id) => indexAxis(id, 4)),
          value: () => 0,
          spatialReference,
        }),
        {
          operation: analysisCropOperationId,
          parameters: { displayAxes: ids, x: 1, y: 2, width: 2, height: 2 },
        },
      )
      const [longitude, latitude] = ids[0] === 'lon' ? [1, 2] : [2, 1]
      expect(cropped.spatialReference?.pixelToModel).toEqual([
        2,
        0,
        10 + 2 * longitude,
        0,
        -1,
        50 - latitude,
      ])
    }
  })
})

describe('sample positions of uncalibrated axes', () => {
  const source = memoryDataset({
    axes: [indexAxis('x', 6, 'degree'), indexAxis('y', 4, 'degree')],
    sampleType: 'uint8',
    value: ({ x = 0 }) => x + 1,
  })
  const crop = (x: number, y: number): Step => ({
    operation: analysisCropOperationId,
    parameters: { displayAxes: ['x', 'y'], x, y, width: 3, height: 2 },
  })

  it('numbers cropped samples as in the source, through repeated crops', async () => {
    const once = await describeOutput(source, crop(2, 0))
    expect(once.axes).toEqual([
      { id: 'x', kind: 'space', length: 3, coordinates: { type: 'linear', origin: 2, step: 1 } },
      { id: 'y', kind: 'space', length: 2, coordinates: { type: 'index' }, unit: 'degree' },
    ])
    const twice = await describeOutput(source, crop(2, 0), {
      operation: analysisCropOperationId,
      parameters: { displayAxes: ['x', 'y'], x: 1, y: 1, width: 2, height: 1 },
    })
    expect(twice.axes.map(({ coordinates }) => coordinates)).toEqual([
      { type: 'linear', origin: 3, step: 1 },
      { type: 'linear', origin: 1, step: 1 },
    ])
  })

  it('never turns sample numbers into a physical size', async () => {
    const resample: Step = {
      operation: analysisResampleOperationId,
      parameters: { ...plane, width: 3, height: 2, kernel: 'nearest' },
    }
    for (const step of [crop(1, 1), resample]) {
      const descriptor = await describeOutput(source, step)
      expect(descriptor.axes.map(({ unit }) => unit)).toEqual([undefined, undefined])
      const table = await result(source, [step, components], 'objects')
      if (table.kind !== 'table') throw new Error('Expected objects')
      expect(table.columns.filter(({ name }) => name.startsWith('physical'))).toEqual([])
    }
  })
})

describe('missing samples in analysis operations', () => {
  const spatial = (noData: ScientificSpatialReference['noData']): ScientificSpatialReference => ({
    crs: { kind: 'unknown' },
    pixelInterpretation: 'pixel-is-area',
    ...(noData === undefined ? {} : { noData }),
  })
  // One missing sample at (1, 1) between ordinary ones and a zero.
  const at =
    (missing: Value) =>
    ({ x = 0, y = 0 }: Readonly<Record<string, number>>, component: number): Value => {
      const value = x === 1 && y === 1 ? missing : x === 3 ? 0 : 5 + component
      return typeof missing === 'bigint' ? BigInt(value) : value
    }
  const axes = [indexAxis('x', 4), indexAxis('y', 3)]
  const cases = [
    {
      name: 'a map marker per component',
      source: memoryDataset({
        axes,
        components: 2,
        value: (index, component) => at(component === 0 ? 1e6 : 7)(index, component),
        spatialReference: spatial({ kind: 'components', values: [1e6, 7] }),
      }),
    },
    {
      name: 'a decimal marker stored as float32',
      source: memoryDataset({ axes, value: at(-88.8888), noDataValue: -88.8888 }),
    },
    {
      name: 'a map marker written as text',
      source: memoryDataset({
        axes,
        sampleType: 'int16',
        value: at(-9999),
        spatialReference: spatial({ kind: 'scalar', value: '-9999' }),
      }),
    },
    {
      name: 'an exact int64 marker outside the number range',
      source: memoryDataset({
        axes,
        sampleType: 'int64',
        value: at(-(2n ** 63n)),
        spatialReference: spatial({ kind: 'scalar', value: '-9223372036854775808' }),
      }),
    },
    {
      name: 'a range next to the marker',
      source: memoryDataset({
        axes,
        sampleType: 'int16',
        value: at(-1500),
        noDataValue: -2000,
        noDataRange: [-2000, -1000],
      }),
    },
    {
      name: 'NaN',
      source: memoryDataset({
        axes,
        sampleType: 'float64',
        value: at(Number.NaN),
        noDataValue: Number.NaN,
      }),
    },
  ]

  it.each(cases)('leaves $name out of measurements and masks', async ({ source }) => {
    const summary = await result(source, [statistics()], 'statistics')
    expect(statistic(summary, 'invalidCount')).toBe(1)
    expect(statistic(summary, 'finiteCount')).toBe(11)
    expect(statistic(summary, 'minimum')).toBe(0)
    expect(statistic(summary, 'maximum')).toBe(5)

    const histogram = await result(
      source,
      [
        {
          operation: analysisHistogramOperationId,
          parameters: { ...plane, component: 0, bins: 5 },
        },
      ],
      'histogram',
    )
    if (histogram.kind !== 'histogram') throw new Error('Expected a histogram')
    expect([...histogram.counts]).toEqual([3, 0, 0, 0, 8])
    expect([histogram.binEdges[0], histogram.binEdges.at(-1)]).toEqual([0, 5])

    const mask = [1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0]
    const count = source.descriptor.components.length
    expect((await values(source, components)).map(Number)).toEqual(mask)
    expect((await values(source, threshold)).map(Number)).toEqual(mask)
    // The mask has no missing values of its own, so its zeros are measurements.
    const masked = await result(source, [threshold, statistics()], 'statistics')
    expect(statistic(masked, 'finiteCount')).toBe(12)
    const cropped: Step = {
      operation: analysisCropOperationId,
      parameters: { displayAxes: ['x', 'y'], x: 1, y: 1, width: 3, height: 2 },
    }
    expect(
      statistic(await result(source, [cropped, statistics()], 'statistics'), 'invalidCount'),
    ).toBe(1)
    const nearest: Step = {
      operation: analysisResampleOperationId,
      parameters: { ...plane, width: 8, height: 6, kernel: 'nearest' },
    }
    const resampled = await result(source, [nearest, statistics()], 'statistics')
    expect(statistic(resampled, 'invalidCount')).toBe(4)
    expect(await values(source, nearest)).toHaveLength(48 * count)
  })

  it.each(cases.filter(({ name }) => !name.includes('int64')))(
    'leaves $name out of interpolated values and profiles',
    async ({ source }) => {
      const count = source.descriptor.components.length
      const blurred = (await values(source, blur)).map(Number)
      expect(blurred.every((value) => value <= 5.000001)).toBe(true)
      const bilinear = await values(source, {
        operation: analysisResampleOperationId,
        parameters: { ...plane, width: 2, height: 3, kernel: 'bilinear', invalidPolicy: 'ignore' },
      })
      const row = count === 1 ? [5, 2.5] : [5, 6, 2.5, 3]
      expect(bilinear).toEqual([...row, ...row, ...row])
      const cropped: Step = {
        operation: analysisCropOperationId,
        parameters: { displayAxes: ['x', 'y'], x: 0, y: 1, width: 4, height: 2 },
      }
      const profile = await result(
        source,
        [
          cropped,
          {
            operation: analysisLineProfileOperationId,
            parameters: {
              ...plane,
              component: 0,
              components: [0],
              interpolation: 'nearest',
              spacing: 1,
              spacingSpace: 'pixel',
              maxSamples: 8,
              outside: 'error',
              invalidPolicy: 'nan',
            },
          },
        ],
        'profile',
      )
      if (profile.kind !== 'profile') throw new Error('Expected a profile')
      expect([...(profile.series[0]?.values ?? [])]).toEqual([5, Number.NaN, 5, 0])
    },
  )

  it('writes the marker of each component where a projection has no value', async () => {
    const source = memoryDataset({
      axes: [indexAxis('x', 2), indexAxis('y', 1), { ...indexAxis('z', 2), kind: 'other' }],
      sampleType: 'int16',
      components: 2,
      value: ({ x = 0, z = 0 }, component) =>
        x === 1 ? ([-1, -2][component] ?? 0) : z + component,
      spatialReference: spatial({ kind: 'components', values: [-1, -2] }),
    })
    const step = (extra: Parameters): Step => ({
      operation: analysisProjectionOperationId,
      parameters: {
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        reductionAxis: 'z',
        mode: 'max',
        invalidPolicy: 'ignore',
        ...(typeof extra === 'object' ? extra : {}),
      },
    })
    expect(await values(source, step({}))).toEqual([1, 2, -1, -2])
    expect(await values(source, step({ mode: 'mean' }))).toEqual([0.5, 1.5, Number.NaN, Number.NaN])
  })
})

describe('the rule of samples in derived datasets', () => {
  const rules = [2, 3].map((scale) => ({ conversion: { scale, offset: -1, unit: 'HU' } }))
  const source = memoryDataset({
    axes: [indexAxis('x', 4), indexAxis('y', 3), { ...indexAxis('frame', 2), entries: rules }],
    value: () => 1,
  })
  const at = { displayAxes: ['x', 'y'], fixedIndices: [{ axisId: 'frame', index: 1 }] }

  it.each([
    ['slice', { operation: analysisSliceOperationId, parameters: at }],
    [
      'resample',
      { operation: analysisResampleOperationId, parameters: { ...at, width: 2, height: 2 } },
    ],
    [
      'blur',
      { operation: analysisGaussianBlurOperationId, parameters: { ...at, component: 0, sigma: 1 } },
    ],
  ])('keeps the rule of the frame that a %s takes', async (_, step) => {
    const { axes, components } = await describeOutput(source, step)
    expect(axes).toHaveLength(2)
    expect(components).toEqual([{ id: 'c0', kind: 'scalar', ...rules[1] }])
  })

  it('does not combine samples that follow different rules', async () => {
    const parameters = { displayAxes: ['x', 'y'], fixedIndices: [], reductionAxis: 'frame' }
    await expect(
      describeOutput(source, {
        operation: analysisProjectionOperationId,
        parameters: { ...parameters, mode: 'max' },
      }),
    ).rejects.toThrow('follow different rules')
  })
})

describe('source tile types and layouts', () => {
  const large = 2n ** 60n
  const signed = memoryDataset({
    axes: [indexAxis('x', 4), indexAxis('y', 3), { ...indexAxis('z', 2), kind: 'other' }],
    sampleType: 'int64',
    value: ({ x = 0, y = 0, z = 0 }) => BigInt(x + y * 4) * (z === 0 ? -large / 16n : 1n),
  })

  it('keeps signed 64-bit samples exact through merged tiles and derived datasets', async () => {
    const parameters = { displayAxes: ['x', 'y'], fixedIndices: [{ axisId: 'z', index: 0 }] }
    const expected = Array.from({ length: 12 }, (_, index) => (BigInt(index) * -large) / 16n)
    const slice: Step = { operation: analysisSliceOperationId, parameters }
    const nearest: Step = {
      operation: analysisResampleOperationId,
      parameters: { ...parameters, width: 4, height: 3, kernel: 'nearest' },
    }
    const projection: Step = {
      operation: analysisProjectionOperationId,
      parameters: {
        ...parameters,
        fixedIndices: [],
        reductionAxis: 'z',
        mode: 'min',
        invalidPolicy: 'ignore',
      },
    }
    for (const step of [slice, nearest, projection])
      expect(await values(signed, step)).toEqual(expected)
    const crop: Step = {
      operation: analysisCropOperationId,
      parameters: { displayAxes: ['x', 'y'], x: 1, y: 1, width: 3, height: 2 },
    }
    expect(await values(signed, slice, crop)).toEqual([5, 6, 7, 9, 10, 11].map((i) => expected[i]))
    expect(
      await values(signed, slice, {
        operation: analysisThresholdOperationId,
        parameters: { mode: 'less-than', threshold: -(2 ** 53 - 1) },
      }),
    ).toEqual([0, ...Array.from({ length: 11 }, () => 1)])
    // A raster block carries the same exact samples.
    const bytes = await run(signed, [slice], async (outputs) => {
      const blocks = []
      for await (const block of datasetFrom(outputs).readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
      }))
        blocks.push({ x: block.x, y: block.y, view: new DataView(block.data.buffer) })
      return blocks
    })
    for (const { x, y, view } of bytes)
      expect(view.getBigInt64(0)).toBe((BigInt(x + y * 4) * -large) / 16n)
    // Rounding is refused in both directions, as it is for unsigned samples.
    await expect(result(signed, [slice, statistics()], 'statistics')).rejects.toMatchObject({
      cause: { message: 'int64 sample exceeds exact numerical analysis range' },
    })
  })

  it.each([1, 3])('reads planar tiles with %i components through crop and slice', async (count) => {
    const source = memoryDataset({
      axes: [indexAxis('x', 4), indexAxis('y', 3)],
      sampleType: 'uint8',
      components: count,
      planar: true,
      value: ({ x = 0, y = 0 }, component) => component * 100 + y * 10 + x,
    })
    const slice: Step = { operation: analysisSliceOperationId, parameters: plane }
    const crop: Step = {
      operation: analysisCropOperationId,
      parameters: { displayAxes: ['x', 'y'], x: 1, y: 1, width: 2, height: 2 },
    }
    const expected = (points: readonly number[]) =>
      points.flatMap((value) => Array.from({ length: count }, (_, c) => c * 100 + value))
    expect(await values(source, slice)).toEqual(
      expected([0, 1, 2, 3, 10, 11, 12, 13, 20, 21, 22, 23]),
    )
    expect(await values(source, crop)).toEqual(expected([11, 12, 21, 22]))
    expect(
      statistic(await result(source, [slice, crop, statistics()], 'statistics'), 'maximum'),
    ).toBe(22)
  })

  it('accepts a request for the sample type a derived plane already has', async () => {
    const source = memoryDataset({
      axes: [indexAxis('x', 4), indexAxis('y', 3)],
      sampleType: 'float64',
      value: () => 0.1,
    })
    const slice: Step = { operation: analysisSliceOperationId, parameters: plane }
    for (const value of await values(source, slice, blur)) expect(Number(value)).toBeCloseTo(0.1, 6)
  })
})

describe('sampled percentiles', () => {
  const width = 40
  const height = 30
  const source = memoryDataset({
    axes: [indexAxis('x', width), indexAxis('y', height)],
    value: ({ x = 0, y = 0 }) => (x === 7 ? Number.NaN : y * width + x),
  })
  const percentiles = async (maximum: number, tileSize: number) => {
    const collection = await result(
      source,
      [statistics({ percentiles: [5, 50, 95], percentileMaxSamples: maximum })],
      'statistics',
      tileSize,
    )
    if (collection.kind !== 'collection') throw new Error('Expected statistics')
    const profile = collection.results.find(({ name }) => name === 'percentiles')?.result
    if (profile?.kind !== 'profile') throw new Error('Expected percentiles')
    return { values: [...(profile.series[0]?.values ?? [])], metadata: profile.metadata }
  }

  it('does not depend on tile size and stays close to the whole selection', async () => {
    const whole = await percentiles(100, 64)
    for (const tileSize of [3, 7, 16]) expect(await percentiles(100, tileSize)).toEqual(whole)
    expect(whole.metadata).toMatchObject({ sampledValues: 100, maximumSamples: 100 })
    // One standard error of a 100-sample median is about 5 percent of the range.
    const [low = 0, middle = 0, high = 0] = whole.values.map(
      (value) => Number(value) / (width * height),
    )
    expect(Math.abs(low - 0.05)).toBeLessThan(0.08)
    expect(Math.abs(middle - 0.5)).toBeLessThan(0.17)
    expect(Math.abs(high - 0.95)).toBeLessThan(0.08)
  })

  it('stays exact when the finite selection fits', async () => {
    const finite = Array.from({ length: width * height }, (_, index) => index).filter(
      (index) => index % width !== 7,
    )
    const expected = [5, 50, 95].map(
      (percentile) => finite[Math.round((percentile / 100) * (finite.length - 1))],
    )
    expect((await percentiles(finite.length, 7)).values).toEqual(expected)
  })
})
