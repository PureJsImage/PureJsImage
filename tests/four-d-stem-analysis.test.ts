import { describe, expect, it } from 'vitest'
import { createGeneratedFourDStemFixture } from '../benchmark/four-d-stem/generated-fixture.ts'
import {
  createFourDStemAnalysisBundle,
  type DetectorRoi,
  type FourDStemAxisRoles,
  fourDStemOperationParameters,
  inferFourDStemAxisRoles,
  type NavigationRoi,
  scanDiffractionReductionOperationId,
  validateFourDStemAxisRoles,
  virtualDetectorMapOperationId,
} from '../src/analysis/four-d-stem.ts'
import type { AnalysisGraph } from '../src/analysis/index.ts'
import {
  createAnalysisController,
  scientificDatasetCharacteristics,
  scientificDatasetValueTypeId,
} from '../src/analysis/index.ts'
import { createTileRuntime } from '../src/analysis/runtime.ts'
import type {
  DirectNumericTileDataset,
  NumericTile,
  NumericTileReadRequest,
  ScientificDataset,
  ScientificDatasetDescriptor,
  ScientificResource,
  ScientificSpatialReference,
} from '../src/scientific/index.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
} from '../src/scientific/index.ts'
import { mibReader } from '../src/scientific/readers/mib.ts'
import { readRasterSample, validateRasterBlock } from '../src/scientific/samples.ts'
import { MemorySource } from '../src/source.ts'

const roles: FourDStemAxisRoles = Object.freeze({
  navigationX: 'scanX',
  navigationY: 'scanY',
  detectorX: 'kx',
  detectorY: 'ky',
})

const fixtureDataset = async (): Promise<ScientificDataset> => {
  const fixture = createGeneratedFourDStemFixture()
  const hdr: ScientificResource = Object.freeze({
    id: 'hdr',
    name: 'synthetic.hdr',
    source: new MemorySource(fixture.hdr),
  })
  const document = await mibReader.open({
    primary: {
      id: 'mib',
      name: 'synthetic.mib',
      source: new MemorySource(fixture.mib),
    },
    companions: {
      async resolve(request) {
        return request.kind === 'relative-name' && request.name === 'synthetic.hdr'
          ? hdr
          : undefined
      },
    },
  })
  return document.openDataset('diffraction')
}

const uint64Dataset = (samples: readonly bigint[]): DirectNumericTileDataset => {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      {
        id: 'kx',
        kind: 'reciprocal-space',
        length: samples.length,
        coordinates: { type: 'index' },
      },
      { id: 'ky', kind: 'reciprocal-space', length: 1, coordinates: { type: 'index' } },
      { id: 'scanX', kind: 'space', length: 1, coordinates: { type: 'index' } },
      { id: 'scanY', kind: 'space', length: 1, coordinates: { type: 'index' } },
    ],
    sampleType: 'uint64',
    components: [{ id: 'intensity', kind: 'intensity', unit: 'counts' }],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['kx', 'ky']] },
    },
  })
  const numericTileSource = Object.freeze({
    descriptor,
    directSemantics: Object.freeze({
      sourceSampleType: 'uint64' as const,
      nativeSampleType: 'uint64' as const,
      componentCount: 1,
      layout: 'interleaved' as const,
      supportedTargetSampleTypes: Object.freeze(['uint64'] as const),
    }),
    async *readNumericTiles(
      request: Readonly<NumericTileReadRequest>,
    ): AsyncGenerator<NumericTile> {
      const normalized = normalizeScientificPlaneReadRequest(descriptor, request)
      const data = new BigUint64Array(normalized.width * normalized.height)
      for (let y = 0; y < normalized.height; y += 1) {
        for (let x = 0; x < normalized.width; x += 1) {
          data[y * normalized.width + x] = samples[normalized.x + x] ?? 0n
        }
      }
      yield Object.freeze({
        x: normalized.x,
        y: normalized.y,
        width: normalized.width,
        height: normalized.height,
        sampleType: 'uint64' as const,
        componentCount: 1,
        layout: 'interleaved' as const,
        rowStrideElements: normalized.width,
        data,
        release() {},
      })
    },
  })
  return Object.freeze({
    descriptor,
    numericTileSource,
    readPlane() {
      throw new Error('The direct uint64 test dataset should use numeric tiles')
    },
  })
}

/** One detector row at each of two scan positions. */
const markedDataset = (
  sampleType: 'float32' | 'uint64',
  rows: readonly [readonly (number | bigint)[], readonly (number | bigint)[]],
  markers: Pick<ScientificDatasetDescriptor, 'noDataValue' | 'spatialReference'>,
): ScientificDataset => {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'kx', kind: 'reciprocal-space', length: 3, coordinates: { type: 'index' } },
      { id: 'ky', kind: 'reciprocal-space', length: 1, coordinates: { type: 'index' } },
      { id: 'scanX', kind: 'space', length: 2, coordinates: { type: 'index' } },
      { id: 'scanY', kind: 'space', length: 1, coordinates: { type: 'index' } },
    ],
    sampleType,
    components: [{ id: 'intensity', kind: 'intensity', unit: 'counts' }],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['kx', 'ky']] },
    },
    ...markers,
  })
  return {
    descriptor,
    async *readPlane(request) {
      const plane = normalizeScientificPlaneReadRequest(descriptor, request)
      const scanX = plane.fixedIndices.find(({ axisId }) => axisId === 'scanX')?.index ?? 0
      const bytes = sampleType === 'uint64' ? 8 : 4
      const data = new Uint8Array(plane.width * bytes)
      const view = new DataView(data.buffer)
      for (let x = 0; x < plane.width; x += 1) {
        const value = rows[scanX]?.[plane.x + x] ?? 0
        if (typeof value === 'bigint') view.setBigUint64(x * bytes, value)
        else view.setFloat32(x * bytes, value)
      }
      yield {
        x: plane.x,
        y: 0,
        width: plane.width,
        height: 1,
        stride: data.byteLength,
        format: { sampleType, channels: 1, planar: false },
        data,
      }
    },
  }
}

const mapMarker = (
  noData: NonNullable<ScientificSpatialReference['noData']>,
): Pick<ScientificDatasetDescriptor, 'spatialReference'> => ({
  spatialReference: { crs: { kind: 'unknown' }, pixelInterpretation: 'unspecified', noData },
})

const largeNavigationCoordinateDataset = (): {
  readonly dataset: DirectNumericTileDataset
  readonly selectedScanX: number[]
} => {
  const largeScanX = 0x1_0000_0000
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'kx', kind: 'reciprocal-space', length: 1, coordinates: { type: 'index' } },
      { id: 'ky', kind: 'reciprocal-space', length: 1, coordinates: { type: 'index' } },
      {
        id: 'scanX',
        kind: 'space',
        length: largeScanX + 1,
        coordinates: { type: 'index' },
      },
      { id: 'scanY', kind: 'space', length: 1, coordinates: { type: 'index' } },
    ],
    sampleType: 'uint8',
    components: [{ id: 'intensity', kind: 'intensity' }],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['kx', 'ky']] },
    },
  })
  const selectedScanX: number[] = []
  const numericTileSource = Object.freeze({
    descriptor,
    directSemantics: Object.freeze({
      sourceSampleType: 'uint8' as const,
      nativeSampleType: 'uint8' as const,
      componentCount: 1,
      layout: 'interleaved' as const,
      supportedTargetSampleTypes: Object.freeze(['uint8'] as const),
    }),
    async *readNumericTiles(
      request: Readonly<NumericTileReadRequest>,
    ): AsyncGenerator<NumericTile> {
      const normalized = normalizeScientificPlaneReadRequest(descriptor, request)
      selectedScanX.push(
        normalized.fixedIndices.find(({ axisId }) => axisId === 'scanX')?.index ?? -1,
      )
      yield Object.freeze({
        x: normalized.x,
        y: normalized.y,
        width: normalized.width,
        height: normalized.height,
        sampleType: 'uint8' as const,
        componentCount: 1,
        layout: 'interleaved' as const,
        rowStrideElements: normalized.width,
        data: new Uint8Array(normalized.width * normalized.height).fill(1),
        release() {},
      })
    },
  })
  return Object.freeze({
    selectedScanX,
    dataset: Object.freeze({
      descriptor,
      numericTileSource,
      readPlane() {
        throw new Error('The direct large-coordinate dataset should use numeric tiles')
      },
    }),
  })
}

const isDataset = (value: unknown): value is ScientificDataset =>
  value !== null &&
  typeof value === 'object' &&
  'descriptor' in value &&
  'readPlane' in value &&
  typeof value.readPlane === 'function'

const execute = async (
  source: ScientificDataset,
  operationId: string,
  roi: DetectorRoi | NavigationRoi,
  reduction: 'sum' | 'mean',
): Promise<{
  readonly dataset: ScientificDataset
  readonly release: () => Promise<void>
  readonly clear: () => void
}> => {
  const runtime = createTileRuntime({
    limits: { maxCacheBytes: 4_194_304, maxTileBytes: 1_048_576 },
  })
  const bundle = createFourDStemAnalysisBundle({
    runtime,
    tileWidth: 3,
    tileHeight: 2,
    sessionId: 'four-d-stem-test',
  })
  const controller = createAnalysisController({
    ...bundle,
    library: { version: '0.17.0', buildFingerprint: 'four-d-stem-test' },
  })
  const graph: AnalysisGraph = {
    schemaVersion: 1,
    inputs: [{ name: 'source', valueType: { id: scientificDatasetValueTypeId, version: 1 } }],
    nodes: [
      {
        id: 'reduction',
        operation: { id: operationId, version: 1 },
        inputs: [{ port: 'dataset', source: { kind: 'input', input: 'source' } }],
        parameters: fourDStemOperationParameters({ roles, roi, reduction }),
      },
    ],
    outputs: [
      {
        name: 'dataset',
        source: { kind: 'node', nodeId: 'reduction', output: 'dataset' },
      },
    ],
  }
  const bindings = {
    source: {
      value: source,
      identity: {
        kind: 'application-defined' as const,
        namespace: 'purejsimage.tests.4d-stem',
        value: 'generated-mib-v1',
      },
      characteristics: scientificDatasetCharacteristics(source),
    },
  }
  const plan = await controller.planGraph(graph, {
    bindings,
    policy: {
      mode: 'pinned',
      providerId: 'purejsimage.analysis.four-d-stem.reference',
      providerVersion: 1,
    },
  })
  const execution = await controller.executeGraph(plan).result
  const dataset = execution.outputs.get('dataset')
  if (!isDataset(dataset)) throw new Error('4D-STEM operation did not return a dataset')
  return Object.freeze({
    dataset,
    release: () => execution.release(),
    clear: () => runtime.clear(),
  })
}

const values = async (dataset: ScientificDataset): Promise<number[]> => {
  const output: number[] = []
  const horizontal = dataset.descriptor.axes[0]?.id
  const vertical = dataset.descriptor.axes[1]?.id
  if (horizontal === undefined || vertical === undefined) {
    throw new Error('Derived dataset omitted display axes')
  }
  const width = dataset.descriptor.axes[0]?.length
  if (width === undefined) throw new Error('Derived dataset omitted its horizontal axis length')
  const displayAxes = Object.freeze([horizontal, vertical] as const)
  for await (const block of dataset.readPlane({ displayAxes, fixedIndices: [] })) {
    try {
      const layout = validateRasterBlock(block)
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let y = 0; y < block.height; y += 1) {
        for (let x = 0; x < block.width; x += 1) {
          output[(block.y + y) * width + block.x + x] = readRasterSample(
            block.data,
            view,
            y * block.stride + x * layout.bytesPerSample,
            block.format.sampleType,
          )
        }
      }
    } finally {
      block.release?.()
    }
  }
  return output
}

const includes = (roi: DetectorRoi | NavigationRoi, x: number, y: number): boolean => {
  if (roi.kind === 'point') return x === roi.x && y === roi.y
  const sampleX = x + 0.5
  const sampleY = y + 0.5
  if (roi.kind === 'rectangle') {
    return (
      sampleX >= roi.x &&
      sampleX < roi.x + roi.width &&
      sampleY >= roi.y &&
      sampleY < roi.y + roi.height
    )
  }
  const squared = (sampleX - roi.x) ** 2 + (sampleY - roi.y) ** 2
  if (roi.kind === 'circle') return squared <= roi.radius ** 2
  return squared >= roi.innerRadius ** 2 && squared <= roi.outerRadius ** 2
}

const expectedVirtual = (roi: DetectorRoi, reduction: 'sum' | 'mean'): number[] => {
  const fixture = createGeneratedFourDStemFixture()
  const [scanWidth, scanHeight] = fixture.manifest.scanShape
  const [detectorWidth, detectorHeight] = fixture.manifest.detectorShape
  const output: number[] = []
  for (let scanY = 0; scanY < scanHeight; scanY += 1) {
    for (let scanX = 0; scanX < scanWidth; scanX += 1) {
      let sum = 0
      let count = 0
      for (let detectorY = 0; detectorY < detectorHeight; detectorY += 1) {
        for (let detectorX = 0; detectorX < detectorWidth; detectorX += 1) {
          if (!includes(roi, detectorX, detectorY)) continue
          sum += fixture.valueAt(scanX, scanY, detectorX, detectorY)
          count += 1
        }
      }
      output.push(reduction === 'mean' ? sum / count : sum)
    }
  }
  return output
}

const expectedScan = (roi: NavigationRoi, reduction: 'sum' | 'mean'): number[] => {
  const fixture = createGeneratedFourDStemFixture()
  const [scanWidth, scanHeight] = fixture.manifest.scanShape
  const [detectorWidth, detectorHeight] = fixture.manifest.detectorShape
  const positions: (readonly [number, number])[] = []
  for (let scanY = 0; scanY < scanHeight; scanY += 1) {
    for (let scanX = 0; scanX < scanWidth; scanX += 1) {
      if (includes(roi, scanX, scanY)) positions.push([scanX, scanY])
    }
  }
  const output: number[] = []
  for (let detectorY = 0; detectorY < detectorHeight; detectorY += 1) {
    for (let detectorX = 0; detectorX < detectorWidth; detectorX += 1) {
      let sum = 0
      for (const [scanX, scanY] of positions) {
        sum += fixture.valueAt(scanX, scanY, detectorX, detectorY)
      }
      output.push(reduction === 'mean' ? sum / positions.length : sum)
    }
  }
  return output
}

describe('explicit 4D-STEM analysis bundle', () => {
  it('recognizes only strongly labeled spatial and reciprocal-space axis pairs', async () => {
    const dataset = await fixtureDataset()
    expect(inferFourDStemAxisRoles(dataset.descriptor)).toEqual({
      status: 'recognized',
      roles,
      reason: 'Two labeled space axes and two labeled reciprocal-space axes were recognized',
    })
    expect(validateFourDStemAxisRoles(dataset.descriptor, roles)).toEqual(roles)
  })

  it('requires an override when semantic axis pairs have no X/Y evidence', () => {
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [
        { id: 'a', kind: 'reciprocal-space', length: 2, coordinates: { type: 'index' } },
        { id: 'b', kind: 'reciprocal-space', length: 2, coordinates: { type: 'index' } },
        { id: 'c', kind: 'space', length: 2, coordinates: { type: 'index' } },
        { id: 'd', kind: 'space', length: 2, coordinates: { type: 'index' } },
      ],
      sampleType: 'uint16',
      components: [{ id: 'counts', kind: 'intensity' }],
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['a', 'b']] },
      },
    })
    expect(inferFourDStemAxisRoles(descriptor)).toMatchObject({ status: 'ambiguous' })
    expect(
      validateFourDStemAxisRoles(descriptor, {
        navigationX: 'c',
        navigationY: 'd',
        detectorX: 'a',
        detectorY: 'b',
      }),
    ).toEqual({ navigationX: 'c', navigationY: 'd', detectorX: 'a', detectorY: 'b' })
  })

  it('does not classify an ordinary four-axis volume as 4D-STEM', () => {
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [
        { id: 'x', kind: 'space', length: 2, coordinates: { type: 'index' } },
        { id: 'y', kind: 'space', length: 2, coordinates: { type: 'index' } },
        { id: 'z', kind: 'space', length: 2, coordinates: { type: 'index' } },
        { id: 'time', kind: 'time', length: 2, coordinates: { type: 'index' } },
      ],
      sampleType: 'float32',
      components: [{ id: 'value', kind: 'scalar' }],
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      },
    })
    expect(inferFourDStemAxisRoles(descriptor)).toEqual({
      status: 'unsupported',
      reason: '4D-STEM recognition requires exactly two space and two reciprocal-space axes',
    })
  })

  it.each([
    [{ kind: 'point', x: 8, y: 7 } as const, 'sum' as const],
    [{ kind: 'rectangle', x: 5, y: 4, width: 6, height: 5 } as const, 'mean' as const],
    [{ kind: 'circle', x: 8.5, y: 7.5, radius: 3.25 } as const, 'sum' as const],
    [
      { kind: 'annulus', x: 8.5, y: 7.5, innerRadius: 3.5, outerRadius: 6 } as const,
      'mean' as const,
    ],
  ])('matches exact virtual detector output for %o %s', async (roi, reduction) => {
    const source = await fixtureDataset()
    const result = await execute(source, virtualDetectorMapOperationId, roi, reduction)
    try {
      expect(result.dataset.descriptor.axes.map(({ id, length }) => ({ id, length }))).toEqual([
        { id: 'scanX', length: 7 },
        { id: 'scanY', length: 5 },
      ])
      expect(await values(result.dataset)).toEqual(expectedVirtual(roi, reduction))
    } finally {
      await result.release()
      result.clear()
    }
  })

  it.each([
    [{ kind: 'point', x: 2, y: 1 } as const, 'sum' as const],
    [{ kind: 'rectangle', x: 1, y: 1, width: 5, height: 3 } as const, 'mean' as const],
    [{ kind: 'circle', x: 3.5, y: 2.5, radius: 2.25 } as const, 'sum' as const],
  ])('matches exact scan-region diffraction output for %o %s', async (roi, reduction) => {
    const source = await fixtureDataset()
    const result = await execute(source, scanDiffractionReductionOperationId, roi, reduction)
    try {
      expect(result.dataset.descriptor.axes.map(({ id, length }) => ({ id, length }))).toEqual([
        { id: 'kx', length: 17 },
        { id: 'ky', length: 15 },
      ])
      expect(await values(result.dataset)).toEqual(expectedScan(roi, reduction))
    } finally {
      await result.release()
      result.clear()
    }
  })

  it('keeps the bundle explicit and rejects false 4D-STEM roles before reading', async () => {
    const source = await fixtureDataset()
    const runtime = createTileRuntime()
    const bundle = createFourDStemAnalysisBundle({ runtime })
    expect(bundle.operations.capabilitySnapshot.operations.map(({ id }) => id)).toEqual([
      virtualDetectorMapOperationId,
      scanDiffractionReductionOperationId,
    ])
    const parameters = fourDStemOperationParameters({
      roles: { ...roles, detectorX: 'scanX' },
      roi: { kind: 'point', x: 0, y: 0 },
      reduction: 'sum',
    })
    const normalized = bundle.operations
      .get(virtualDetectorMapOperationId, 1)
      ?.normalizeParameters(parameters)
    expect(normalized?.valid).toBe(false)
    expect(source.descriptor.metadata).not.toHaveProperty('purejsimage:4d-stem')
    runtime.clear()
  })

  it('honors cancellation before a derived tile starts', async () => {
    const source = await fixtureDataset()
    const result = await execute(
      source,
      virtualDetectorMapOperationId,
      { kind: 'annulus', x: 8.5, y: 7.5, innerRadius: 2, outerRadius: 7 },
      'sum',
    )
    const controller = new AbortController()
    controller.abort(new Error('stale viewport'))
    const iterator = result.dataset
      .readPlane({
        displayAxes: ['scanX', 'scanY'],
        fixedIndices: [],
        signal: controller.signal,
      })
      [Symbol.asyncIterator]()
    await expect(iterator.next()).rejects.toThrow('stale viewport')
    await result.release()
    result.clear()
  })

  it('keeps uint64 point reductions exact and rejects an unsafe virtual-detector mean', async () => {
    const source = uint64Dataset([7n, 9n])
    const point = await execute(
      source,
      scanDiffractionReductionOperationId,
      { kind: 'point', x: 0, y: 0 },
      'sum',
    )
    try {
      expect(await values(point.dataset)).toEqual([7, 9])
    } finally {
      await point.release()
      point.clear()
    }

    const unsafe = await execute(
      uint64Dataset([BigInt(Number.MAX_SAFE_INTEGER), 1n]),
      virtualDetectorMapOperationId,
      { kind: 'rectangle', x: 0, y: 0, width: 2, height: 1 },
      'mean',
    )
    try {
      await expect(values(unsafe.dataset)).rejects.toThrow('exceeds exact float64 integer output')
    } finally {
      await unsafe.release()
      unsafe.clear()
    }
  })

  it.each([
    { name: 'a dataset marker', marker: 9, markers: { noDataValue: 9 } },
    { name: 'a decimal float32 marker', marker: -9999.1, markers: { noDataValue: -9999.1 } },
    {
      name: 'a marker in the map metadata',
      marker: 9,
      markers: mapMarker({ kind: 'scalar', value: '9' }),
    },
    {
      name: 'a component marker',
      marker: 9,
      markers: mapMarker({ kind: 'components', values: [9] }),
    },
    { name: 'a NaN dataset marker', marker: Number.NaN, markers: { noDataValue: Number.NaN } },
    {
      name: 'a NaN marker in the map metadata',
      marker: Number.NaN,
      markers: mapMarker({ kind: 'scalar', value: 'nan' }),
    },
  ])('leaves samples equal to $name out of both reductions', async ({ marker, markers }) => {
    const source = markedDataset(
      'float32',
      [
        [1, marker, 3],
        [marker, marker, 5],
      ],
      markers,
    )
    const detector = { kind: 'rectangle', x: 0, y: 0, width: 3, height: 1 } as const
    const virtual = await execute(source, virtualDetectorMapOperationId, detector, 'mean')
    const scan = { kind: 'rectangle', x: 0, y: 0, width: 2, height: 1 } as const
    const pattern = await execute(source, scanDiffractionReductionOperationId, scan, 'mean')
    try {
      expect(await values(virtual.dataset)).toEqual([2, 5])
      expect(await values(pattern.dataset)).toEqual([1, Number.NaN, 4])
    } finally {
      await virtual.release()
      await pattern.release()
      virtual.clear()
      pattern.clear()
    }
  })

  it.each([
    { name: 'the marker is another value', markers: { noDataValue: 9 }, second: 6 },
    { name: 'there is no marker', markers: {}, second: 15 },
  ])('still propagates NaN samples when $name', async ({ markers, second }) => {
    const source = markedDataset(
      'float32',
      [
        [1, Number.NaN, 9],
        [2, 4, 9],
      ],
      markers,
    )
    const roi = { kind: 'rectangle', x: 0, y: 0, width: 3, height: 1 } as const
    const result = await execute(source, virtualDetectorMapOperationId, roi, 'sum')
    try {
      expect(await values(result.dataset)).toEqual([Number.NaN, second])
    } finally {
      await result.release()
      result.clear()
    }
  })

  it('compares 64-bit samples with a marker that is not an exact number', async () => {
    const marker = 18_446_744_073_709_551_615n
    const source = markedDataset(
      'uint64',
      [
        [7n, marker, 3n],
        [8n, 9n, 5n],
      ],
      { noDataValue: Number(marker), ...mapMarker({ kind: 'scalar', value: String(marker) }) },
    )
    const read = async (x: number) => {
      const roi = { kind: 'point', x, y: 0 } as const
      const result = await execute(source, virtualDetectorMapOperationId, roi, 'sum')
      try {
        return await values(result.dataset)
      } finally {
        await result.release()
        result.clear()
      }
    }
    expect(await read(0)).toEqual([7, 8])
    expect(await read(1)).toEqual([Number.NaN, 9])
  })

  it('preserves safe navigation coordinates above the uint32 range', async () => {
    const source = largeNavigationCoordinateDataset()
    const scanX = 0x1_0000_0000
    const result = await execute(
      source.dataset,
      scanDiffractionReductionOperationId,
      { kind: 'point', x: scanX, y: 0 },
      'sum',
    )
    try {
      expect(await values(result.dataset)).toEqual([1])
      expect(source.selectedScanX).toEqual([scanX])
    } finally {
      await result.release()
      result.clear()
    }
  })
})
