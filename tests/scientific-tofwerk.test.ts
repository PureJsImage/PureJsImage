import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createEvidenceSession } from '../src/evidence.ts'
import { prepareSpectralWindows, ScientificReaderRegistry } from '../src/scientific/index.ts'
import { openHdf5File } from '../src/scientific/readers/hdf5.ts'
import { tofwerkReader } from '../src/scientific/readers/tofwerk.ts'
import { MemorySource } from '../src/source.ts'
import { sparseFibtof } from './helpers/fibtof.ts'

const bytes = () => readFileSync('tests/fixtures/scientific-containers/fibtof.h5')
const primary = (data = bytes()) => ({
  id: 'scan',
  name: 'scan.h5',
  source: new MemorySource(data),
})
const positions = [
  { axisId: 'x', index: 2 },
  { axisId: 'y', index: 1 },
]

describe('Tofwerk fibTOF stored nominal peaks', () => {
  it('preserves fractional intensities, mass bounds and relative scan coordinates', async () => {
    const doc = await tofwerkReader.open({ primary: primary() })
    try {
      const d = await doc.openDataset('peaks')
      expect(d.descriptor.axes).toMatchObject([
        { id: 'depth', kind: 'index', length: 3, coordinates: { type: 'index' } },
        { id: 'y', unit: 'µm', length: 4, coordinates: { type: 'linear', origin: 0, step: 2 } },
        { id: 'x', unit: 'µm', length: 4, coordinates: { type: 'linear', origin: 0, step: 2 } },
        {
          id: 'mass',
          unit: 'Da',
          length: 4,
          coordinates: { type: 'lookup', values: [1, 2, 3, 4] },
        },
      ])
      expect(d.descriptor.metadata).toMatchObject({
        tofwerk: { lower: [0.5, 1.5, 2.5, 3.5], upper: [1.5, 2.5, 3.5, 4.5] },
      })
      if (!d.readSeries) throw new Error('Expected a depth series')
      const depth = []
      for await (const block of d.readSeries({
        axisId: 'depth',
        fixedIndices: [...positions, { axisId: 'mass', index: 1 }],
      })) {
        const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let i = 0; i < block.length; i++) depth.push(view.getFloat32(4 * i))
      }
      expect(depth).toEqual([121.25, 1121.25, 2121.25])
      const result = []
      for await (const block of d.readPlane({
        displayAxes: ['mass', 'depth'],
        fixedIndices: positions,
        x: 1,
        y: 1,
        width: 2,
        height: 2,
      })) {
        const v = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        result.push([block.x, block.y, v.getFloat32(0)])
      }
      expect(result).toEqual([
        [1, 1, 1121.25],
        [2, 1, 1122.25],
        [1, 2, 2121.25],
        [2, 2, 2122.25],
      ])
    } finally {
      await doc.close?.()
    }
  })

  it('sums two nominal masses across four spatial chunks, then reuses each chunk', async () => {
    const session = createEvidenceSession()
    const doc = await new ScientificReaderRegistry([tofwerkReader]).open({
      primary: primary(),
      evidence: session.context,
      hdf5ChunkCacheBytes: 128,
    })
    try {
      const d = await doc.openDataset('peaks')
      const measurement = prepareSpectralWindows(d, {
        spectralAxis: 'mass',
        unit: 'Da',
        selection: {
          displayAxes: ['x', 'y'],
          fixedIndices: [{ axisId: 'depth', index: 1 }],
          x: 1,
          y: 1,
          width: 2,
          height: 2,
        },
        windows: [{ name: 'sum', from: 2, to: 3, reduction: 'sum' }],
      })
      // Each mass has its own chunks. The small window fits one output tile.
      expect(measurement.plan.access).toBe('selected-planes')
      for (let pass = 0; pass < 2; pass++) {
        const values = []
        for await (const tile of measurement.read()) {
          values.push(...tile.data)
          tile.release()
        }
        expect(values).toEqual([2223.5, 2243.5, 2423.5, 2443.5])
      }
    } finally {
      await doc.close?.()
    }
    const report = session.finalize()
    expect(report.physicalTransfers).toMatchObject({ cacheMisses: 8, cacheHits: 8 })
    expect(report.managedMemory).toMatchObject({ peakLiveBytes: 128, currentLiveBytes: 0 })
  })

  it.each([0, 128])(
    'distinguishes stored zeros from missing peaks with %i cache bytes',
    async (cache) => {
      const scan = primary(sparseFibtof())
      const doc = await tofwerkReader.open({
        primary: scan,
        ...(cache ? { hdf5ChunkCacheBytes: cache } : {}),
      })
      try {
        const peaks = await doc.openDataset('peaks')
        const sum = async (to: number) => {
          const measurement = prepareSpectralWindows(peaks, {
            spectralAxis: 'mass',
            unit: 'Da',
            selection: {
              displayAxes: ['x', 'y'],
              fixedIndices: [{ axisId: 'depth', index: 2 }],
              x: 2,
              y: 2,
              width: 1,
              height: 1,
            },
            windows: [{ name: 'sum', from: 3, to, reduction: 'sum' }],
          })
          const values = []
          for await (const tile of measurement.read()) {
            values.push(...tile.data)
            tile.release()
          }
          return values
        }
        await expect(sum(3)).resolves.toEqual([0])
        await expect(sum(4)).rejects.toMatchObject({
          code: 'UNSUPPORTED_OPERATION',
          message: expect.stringContaining('no stored chunk at [2, 2, 2, 3]'),
        })
      } finally {
        await doc.close?.()
      }
      const file = await openHdf5File(scan.source)
      try {
        const values = []
        for await (const block of file.readDataset('/PeakData/PeakData', {
          start: [2, 2, 2, 3],
          shape: [1, 1, 1, 1],
        }))
          values.push(...block.data)
        expect(values).toEqual([0, 0, 0, 0])
      } finally {
        file.close()
      }
    },
  )

  it.each([
    ['Tofwerk AG', 'Other Type', 'user block'],
    ['FIBParams', 'FIZParams', 'instrument groups'],
    ['ViewField', 'FieldView', 'ViewField'],
    ['nominal', 'unknown', 'stored nominal'],
    ['PeakTable', 'OtherData', 'peak table'],
  ])('refuses an unconfirmed %s field', async (field, replacement, reason) => {
    const data = bytes()
    const at = data.indexOf(field)
    expect(at).toBeGreaterThan(0)
    data.write(replacement, at)
    await expect(tofwerkReader.open({ primary: primary(data) })).rejects.toThrow(reason)
  })

  it('refuses an invalid mass and an array longer than its acquisition metadata', async () => {
    const badMass = bytes()
    badMass.writeFloatLE(Number.NaN, badMass.indexOf('nominal') + 64)
    await expect(tofwerkReader.open({ primary: primary(badMass) })).rejects.toThrow('increasing')
    const short = bytes()
    // The v1 attribute stores its scalar after the padded name, datatype and dataspace.
    const value = short.indexOf('NbrPeaks') + 40
    expect(short.readInt32LE(value)).toBe(4)
    short.writeInt32LE(3, value)
    await expect(tofwerkReader.open({ primary: primary(short) })).rejects.toThrow('NbrPeaks')
  })

  it('rejects a raw-only scan and propagates cancellation', async () => {
    const raw = bytes()
    const at = raw.indexOf('PeakData', raw.indexOf('PeakData') + 1)
    expect(at).toBeGreaterThan(0)
    raw.write('RawPeaks', at)
    await expect(tofwerkReader.open({ primary: primary(raw) })).rejects.toThrow('EventList')
    await expect(
      tofwerkReader.probe({
        primary: primary(),
        signal: AbortSignal.abort(new Error('cancelled')),
      }),
    ).rejects.toThrow('cancelled')
  })
})
