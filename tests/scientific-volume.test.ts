import { describe, expect, it } from 'vitest'
import { rasterSampleBytes, type RasterBlock, type RasterSampleType } from '../src/raster.ts'
import type {
  MultidimensionalRasterDataset,
  RasterChannelInfo,
  RasterPlaneRequest,
} from '../src/scientific/legacy-dataset.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificDataset,
  ScientificDatasetDescriptor,
  ScientificPlaneReadRequest,
  ScientificSpatialReference,
} from '../src/scientific/dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
} from '../src/scientific/dataset.ts'
import { measureScientificPlane } from '../src/scientific/render.ts'
import { readRasterSample, writeRasterSample } from '../src/scientific/samples.ts'
import { projectScientificVolume, sliceScientificVolume } from '../src/scientific/volume.ts'

class LegacyVolumeDataset implements MultidimensionalRasterDataset {
  readonly sizeX: number
  readonly sizeY: number
  readonly sizeZ: number
  readonly sizeC = 1
  readonly sizeT = 1
  readonly sampleType: RasterSampleType
  readonly dimensionOrder = 'XYZCT'
  readonly channels: readonly RasterChannelInfo[] = Object.freeze([{ samplesPerPixel: 1 }])
  readonly physicalSizeX = Object.freeze({ value: 1, unit: 'µm' })
  readonly physicalSizeY = Object.freeze({ value: 2, unit: 'µm' })
  readonly physicalSizeZ = Object.freeze({ value: 3, unit: 'µm' })
  readonly noDataValue?: number
  readonly requests: RasterPlaneRequest[] = []
  readonly #values: readonly number[]

  constructor(
    width: number,
    height: number,
    depth: number,
    values: readonly number[],
    sampleType: RasterSampleType = 'float32',
    noDataValue?: number,
  ) {
    this.sizeX = width
    this.sizeY = height
    this.sizeZ = depth
    this.#values = values
    this.sampleType = sampleType
    if (noDataValue !== undefined) this.noDataValue = noDataValue
  }

  async *readPlane(request: Readonly<RasterPlaneRequest>): AsyncGenerator<RasterBlock> {
    this.requests.push(request)
    const x = request.x ?? 0
    const y = request.y ?? 0
    const width = request.width ?? this.sizeX - x
    const height = request.height ?? this.sizeY - y
    const bytes = rasterSampleBytes(this.sampleType)
    for (let localY = 0; localY < height; localY += 2) {
      const blockHeight = Math.min(2, height - localY)
      const output = new Uint8Array(width * blockHeight * bytes)
      const view = new DataView(output.buffer)
      for (let row = 0; row < blockHeight; row += 1) {
        for (let column = 0; column < width; column += 1) {
          const source = (request.z * this.sizeY + y + localY + row) * this.sizeX + x + column
          writeRasterSample(
            view,
            (row * width + column) * bytes,
            this.sampleType,
            this.#values[source] ?? Number.NaN,
          )
        }
      }
      yield {
        x,
        y: y + localY,
        width,
        height: blockHeight,
        stride: width * bytes,
        format: { sampleType: this.sampleType, channels: 1, planar: false },
        data: output,
      }
    }
  }
}

const collect = async (dataset: MultidimensionalRasterDataset): Promise<number[]> => {
  const values: number[] = []
  for await (const block of dataset.readPlane({ z: 0, c: 0, t: 0 })) {
    const bytes = rasterSampleBytes(block.format.sampleType)
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let y = 0; y < block.height; y += 1) {
      for (let x = 0; x < block.width; x += 1) {
        values.push(
          readRasterSample(block.data, view, y * block.stride + x * bytes, block.format.sampleType),
        )
      }
    }
  }
  return values
}

class ArbitraryAxisVolumeDataset implements ScientificDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly requests: ScientificPlaneReadRequest[] = []

  constructor(extra: Partial<ScientificDatasetDescriptor> = {}) {
    this.descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [
        {
          id: 'scanX',
          kind: 'space',
          length: 2,
          unit: 'nm',
          coordinates: { type: 'linear', origin: 10, step: 2 },
        },
        {
          id: 'scanY',
          kind: 'space',
          length: 2,
          unit: 'nm',
          coordinates: { type: 'linear', origin: 20, step: 3 },
        },
        { id: 'energy', kind: 'spectral', length: 3, coordinates: { type: 'index' } },
      ],
      sampleType: 'float32',
      components: [{ id: 'value', kind: 'scalar' }],
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'any-axis-pair' },
      },
      ...extra,
    })
  }

  async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncGenerator<RasterBlock> {
    const normalized = normalizeScientificPlaneReadRequest(this.descriptor, request)
    this.requests.push(normalized)
    const energy = normalized.fixedIndices.find((fixed) => fixed.axisId === 'energy')?.index ?? 0
    const output = new Uint8Array(normalized.width * normalized.height * 4)
    const view = new DataView(output.buffer)
    for (let index = 0; index < normalized.width * normalized.height; index += 1) {
      view.setFloat32(index * 4, energy * 10 + normalized.y * normalized.width + index, false)
    }
    yield {
      x: normalized.x,
      y: normalized.y,
      width: normalized.width,
      height: normalized.height,
      stride: normalized.width * 4,
      format: { sampleType: 'float32', channels: 1, planar: false },
      data: output,
    }
  }
}

const collectScientific = async (dataset: ScientificDataset): Promise<number[]> => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['scanX', 'scanY'],
    fixedIndices: [],
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let index = 0; index < block.width * block.height; index += 1) {
      values.push(view.getFloat64(index * 8, false))
    }
  }
  return values
}

const mapReference: ScientificSpatialReference = {
  crs: { kind: 'projected', authority: 'EPSG', code: 32_618 },
  pixelInterpretation: 'pixel-is-point',
  pixelToModel: [2, 0, 10, 0, -3, 20],
}

describe('missing samples of labeled volumes', () => {
  // Sample values are energy * 10 + index, so 21 is stored once, at energy 2 and scanX 1.
  it.each([
    { name: 'dataset', extra: { noDataValue: 21 } },
    {
      name: 'map metadata',
      extra: { spatialReference: { ...mapReference, noData: { kind: 'scalar', value: '21' } } },
    },
    {
      name: 'component',
      extra: {
        spatialReference: { ...mapReference, noData: { kind: 'components', values: [21] } },
      },
    },
  ] satisfies readonly { name: string; extra: Partial<ScientificDatasetDescriptor> }[])(
    'leaves the $name marker out of projections and keeps it on slices',
    async ({ extra }) => {
      const source = new ArbitraryAxisVolumeDataset(extra)
      const project = (mode: 'max' | 'mean') =>
        projectScientificVolume(source, {
          displayAxes: ['scanX', 'scanY'],
          axis: 'energy',
          fixedIndices: [],
          mode,
        })
      expect(await collectScientific(project('mean'))).toEqual([10, 6, 12, 13])
      const plane = { displayAxes: ['scanX', 'scanY'] as const, fixedIndices: [] }
      expect(await measureScientificPlane(project('max'), { plane })).toMatchObject({
        finiteSamples: 4,
        range: { min: 11, max: 23 },
      })
      const slice = sliceScientificVolume(source, {
        displayAxes: ['scanX', 'scanY'],
        fixedIndices: [{ axisId: 'energy', index: 2 }],
      })
      expect(slice.descriptor.noDataValue).toBe(source.descriptor.noDataValue)
      expect(slice.descriptor.spatialReference).toEqual(source.descriptor.spatialReference)
      expect(await measureScientificPlane(slice, { plane })).toMatchObject({
        finiteSamples: 3,
        range: { min: 20, max: 23 },
      })
    },
  )

  it('keeps the transform of each level only while both map axes remain', () => {
    const lengths = (x: number, y: number) => [
      { axisId: 'scanX', length: x },
      { axisId: 'scanY', length: y },
      { axisId: 'energy', length: 3 },
    ]
    const overview: ScientificSpatialReference = {
      ...mapReference,
      pixelToModel: [4, 0, 11, 0, -6, 18.5],
      noData: { kind: 'scalar', value: 21 },
    }
    const source = new ArbitraryAxisVolumeDataset({
      spatialReference: mapReference,
      levels: [
        { level: 0, axisLengths: lengths(2, 2) },
        { level: 1, axisLengths: lengths(1, 1), spatialReference: overview },
      ],
      capabilities: {
        regionReads: true,
        resolutionLevels: true,
        planeReads: { kind: 'any-axis-pair' },
      },
    })
    const kept = sliceScientificVolume(source, {
      displayAxes: ['scanX', 'scanY'],
      fixedIndices: [{ axisId: 'energy', index: 2 }],
    }).descriptor
    expect(kept.spatialReference).toEqual(mapReference)
    expect(kept.levels.map(({ spatialReference }) => spatialReference)).toEqual([
      undefined,
      overview,
    ])
    const { pixelToModel: _removed, ...marker } = overview
    const cut = sliceScientificVolume(source, {
      displayAxes: ['scanX', 'energy'],
      fixedIndices: [{ axisId: 'scanY', index: 0 }],
    }).descriptor
    expect(cut.spatialReference).toBeUndefined()
    expect(cut.levels.map(({ spatialReference }) => spatialReference)).toEqual([undefined, marker])
  })

  it('keeps the marker of a 64-bit float volume on its slices', () => {
    const slice = (extra: Partial<ScientificDatasetDescriptor>) =>
      sliceScientificVolume(new ArbitraryAxisVolumeDataset({ sampleType: 'float64', ...extra }), {
        displayAxes: ['scanX', 'scanY'],
        fixedIndices: [{ axisId: 'energy', index: 2 }],
      }).descriptor.noDataValue
    expect(slice({ noDataValue: -9999 })).toBe(-9999)
    expect(slice({})).toBeNaN()
  })

  it('compares a decimal marker at the precision of the stored samples', async () => {
    const source = new LegacyVolumeDataset(1, 1, 2, [-9999.1, 4], 'float32', -9999.1)
    expect(await collect(projectScientificVolume(source, { mode: 'mean' }))).toEqual([4])
  })
})

describe('generic scientific volume operations', () => {
  it('preserves labeled display-axis calibration and projects an explicit reduction axis', async () => {
    const source = new ArbitraryAxisVolumeDataset()
    const slice = sliceScientificVolume(source, {
      displayAxes: ['scanX', 'scanY'],
      fixedIndices: [{ axisId: 'energy', index: 2 }],
    })
    expect(slice.descriptor.axes).toMatchObject([
      { id: 'scanX', unit: 'nm', coordinates: { type: 'linear', origin: 10, step: 2 } },
      { id: 'scanY', unit: 'nm', coordinates: { type: 'linear', origin: 20, step: 3 } },
    ])
    const sliced: number[] = []
    for await (const block of slice.readPlane({
      displayAxes: ['scanX', 'scanY'],
      fixedIndices: [],
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let index = 0; index < block.width * block.height; index += 1) {
        sliced.push(view.getFloat32(index * 4, false))
      }
    }
    expect(sliced).toEqual([20, 21, 22, 23])

    source.requests.length = 0
    const mean = projectScientificVolume(source, {
      displayAxes: ['scanX', 'scanY'],
      axis: 'energy',
      fixedIndices: [],
      mode: 'mean',
      rowsPerBlock: 1,
    })
    expect(await collectScientific(mean)).toEqual([10, 11, 12, 13])
    expect(source.requests.every((request) => request.height === 1)).toBe(true)
  })

  it('extracts XY, XZ, and YZ slices with logical spacing and bounded source regions', async () => {
    const source = new LegacyVolumeDataset(3, 2, 2, [0, 1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15])
    const xy = sliceScientificVolume(source, { axis: 'xy', index: 1 })
    const xz = sliceScientificVolume(source, { axis: 'xz', index: 1 })
    const yz = sliceScientificVolume(source, { axis: 'yz', index: 2 })
    expect(await collect(xy)).toEqual([10, 11, 12, 13, 14, 15])
    expect(await collect(xz)).toEqual([3, 4, 5, 13, 14, 15])
    expect(await collect(yz)).toEqual([2, 5, 12, 15])
    expect([xz.sizeX, xz.sizeY, xz.physicalSizeX, xz.physicalSizeY]).toEqual([
      3,
      2,
      { value: 1, unit: 'µm' },
      { value: 3, unit: 'µm' },
    ])
    expect([yz.sizeX, yz.sizeY, yz.physicalSizeX, yz.physicalSizeY]).toEqual([
      2,
      2,
      { value: 2, unit: 'µm' },
      { value: 3, unit: 'µm' },
    ])
    expect(source.requests.some((request) => request.width === 1)).toBe(true)
    expect(
      source.requests.every((request) => request.height === undefined || request.height <= 2),
    ).toBe(true)
  })

  it('computes max, min, and float64 mean Z projections in output-row blocks', async () => {
    const source = new LegacyVolumeDataset(
      3,
      2,
      2,
      [0, 1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15],
      'int16',
    )
    const maximum = projectScientificVolume(source, { mode: 'max', rowsPerBlock: 1 })
    const minimum = projectScientificVolume(source, { mode: 'min', rowsPerBlock: 1 })
    const mean = projectScientificVolume(source, { mode: 'mean', rowsPerBlock: 1 })
    expect(maximum.sampleType).toBe('float64')
    expect(minimum.sampleType).toBe('float64')
    expect(await collect(maximum)).toEqual([10, 11, 12, 13, 14, 15])
    expect(await collect(minimum)).toEqual([0, 1, 2, 3, 4, 5])
    expect(mean.sampleType).toBe('float64')
    expect(await collect(mean)).toEqual([5, 6, 7, 8, 9, 10])
    expect(source.requests.every((request) => request.height === 1)).toBe(true)
  })

  it('ignores NaN, infinity, and no-data values and emits NaN with no valid sample', async () => {
    const source = new LegacyVolumeDataset(
      2,
      1,
      3,
      [Number.NaN, -999, 5, Number.POSITIVE_INFINITY, 7, -999],
      'float32',
      -999,
    )
    const maximum = await collect(projectScientificVolume(source, { mode: 'max' }))
    const mean = await collect(projectScientificVolume(source, { mode: 'mean' }))
    expect(maximum[0]).toBe(7)
    expect(maximum[1]).toBeNaN()
    expect(mean[0]).toBe(6)
    expect(mean[1]).toBeNaN()
  })

  it('supports degenerate 1x1x1 volumes and rejects invalid coordinates', async () => {
    const source = new LegacyVolumeDataset(1, 1, 1, [42])
    expect(await collect(sliceScientificVolume(source, { axis: 'yz', index: 0 }))).toEqual([42])
    expect(await collect(projectScientificVolume(source, { mode: 'mean' }))).toEqual([42])
    expect(() => sliceScientificVolume(source, { axis: 'xz', index: 1 })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  })
})
