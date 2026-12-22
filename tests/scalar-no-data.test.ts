import { describe, expect, it } from 'vitest'
import { checkedEntry } from '../src/inspect/cache-entry.ts'
import { describeDataset } from '../src/inspect/describe-dataset.ts'
import { normalizeScientificDatasetDescriptor } from '../src/scientific/dataset.ts'
import {
  toMultidimensionalRasterDataset,
  toScientificDataset,
} from '../src/scientific/dataset-adapters.ts'
import {
  sampleNoData,
  scalarNoData,
  usableSample,
  usableScalar,
} from '../src/scientific/scalar-no-data.ts'
import { sliceScientificVolume } from '../src/scientific/volume.ts'
import { MemorySource } from '../src/source.ts'

describe('missing samples', () => {
  it('leaves out every marker and every sample outside the valid range', () => {
    const missing = scalarNoData({
      sampleType: 'int16',
      levels: [],
      noDataValue: -999,
      otherNoDataValues: [7, 8],
      validRange: [0, 100],
    })
    const values = [-999, -1, 0, 7, 8, 9, 100, 101, Number.NaN]
    expect(values.filter((value) => usableScalar(value, missing))).toEqual([0, 9, 100])
  })

  it('checks both inclusive ranges and all markers together', () => {
    const fields = {
      noDataValue: 1,
      otherNoDataValues: [3],
      validRange: [0, 9],
      noDataRange: [5, 7],
    } as const
    const missing = sampleNoData({ sampleType: 'int64', ...fields }, 0)
    const values = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    expect(values.map(BigInt).filter((x) => usableSample(x, missing))).toEqual([0n, 2n, 4n, 8n, 9n])
    expect([...values, NaN, Infinity, -Infinity].filter((x) => usableScalar(x, missing))).toEqual([
      0, 2, 4, 8, 9,
    ])
    const rounded = scalarNoData({ sampleType: 'float32', noDataRange: [0.7, 0.8] })
    expect(usableScalar(Math.fround(0.7), rounded)).toBe(false)
    expect(usableScalar(Math.fround(0.8), rounded)).toBe(false)
  })

  it('compares limits and markers at the precision of the samples', () => {
    const missing = scalarNoData({
      sampleType: 'float32',
      levels: [],
      otherNoDataValues: [0.3],
      validRange: [0.7, 0.9],
    })
    const values = new Float32Array([0.3, 0.7, 0.9, 0.95])
    expect([...values].map((value) => usableScalar(value, missing))).toEqual([
      false,
      true,
      true,
      false,
    ])
    const below = scalarNoData({ sampleType: 'float32', levels: [], otherNoDataValues: [0.3] })
    expect(usableScalar(Math.fround(0.3), below)).toBe(false)
    expect(usableScalar(Math.fround(0.4), below)).toBe(true)
  })

  it('compares 64-bit samples without rounding', () => {
    const large = Number.MAX_SAFE_INTEGER
    const missing = sampleNoData(
      { sampleType: 'int64', levels: [], otherNoDataValues: [5], validRange: [0, large] },
      0,
    )
    const values = [-1n, 4n, 5n, BigInt(large), BigInt(large) + 1n]
    expect(values.filter((value) => usableSample(value, missing))).toEqual([4n, BigInt(large)])
  })

  it('keeps the markers and limits in slices and shows them in inspect', async () => {
    const markers = {
      noDataValue: -999,
      otherNoDataValues: [-998],
      validRange: [-50, 400] as const,
      noDataRange: [1, 5] as const,
    }
    const dataset = {
      descriptor: normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes: ['x', 'y', 'z'].map((id) => ({
          id,
          kind: 'space',
          length: 2,
          coordinates: { type: 'index' },
        })),
        sampleType: 'int16',
        components: [{ id: 'value', kind: 'scalar' }],
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: { kind: 'any-axis-pair' },
        },
        ...markers,
      }),
      async *readPlane() {},
    }
    const legacy = toMultidimensionalRasterDataset(dataset)
    expect(toScientificDataset(legacy).descriptor).toMatchObject(markers)
    const slice = sliceScientificVolume(dataset, {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 1 }],
    })
    expect(slice.descriptor).toMatchObject(markers)
    const described = await describeDataset(slice.descriptor, 0)
    expect(described).toMatchObject({
      noData: -999,
      otherNoData: [-998],
      noDataRange: [1, 5],
      validRange: [-50, 400],
    })
    const entry = {
      primary: 'a.nc',
      status: 'open',
      code: 'METADATA_OPEN',
      verified: 'metadata',
      reader: { id: 'test', version: '1.0.0' },
      datasetCount: 1,
      datasets: [described],
      members: [{ path: 'a.nc', role: 'primary', byteLength: 1, sha256: 'x' }],
    }
    const sources = new Map([
      ['a.nc', { source: new MemorySource(new Uint8Array(1)), sha256: 'x' }],
    ])
    expect(checkedEntry(entry, 'a.nc', sources)).toBe(true)
    expect(
      checkedEntry(
        { ...entry, datasets: [{ ...described, noDataRange: [3, 2] }] },
        'a.nc',
        sources,
      ),
    ).toBe(false)
    const wrong = { ...entry, datasets: [{ ...described, validRange: [1] }] }
    expect(checkedEntry(wrong, 'a.nc', sources)).toBe(false)
  })
})
