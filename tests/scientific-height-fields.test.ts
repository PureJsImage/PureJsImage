import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/index.ts'
import {
  al3dReader,
  bcrfReader,
  datxReader,
  frtReader,
  lextReader,
  mdtReader,
  miReader,
  opdReader,
  opdxReader,
  pluReader,
  pluxReader,
  sdfReader,
  vkReader,
} from '../src/scientific/readers/all.ts'
import {
  al3dFixture,
  bcrfFixture,
  frtFixture,
  mdtFixture,
  miFixture,
  opdFixture,
  opdxFixture,
  pluFixture,
  sdfFixture,
  vkFixture,
} from './helpers/instrument-arrays.ts'
import { inspect, instrumentFile, planeValues, resource, text } from './instrument-fixtures.ts'

describe('scientific height fields', () => {
  it('uses the Alicona depth offset and distinct X and Y pitch', async () => {
    const bytes = al3dFixture()
    const { values, axes } = await inspect(al3dReader, 'scan.al3d', bytes)
    expect(values).toEqual([0, 0, 0, -0.25, 0, 0])
    expect(axes[1]?.coordinates).toMatchObject({ step: 0.00002 })
    await expect(inspect(al3dReader, 'scan.al3d', bytes.slice(0, -1))).rejects.toThrow()
  })
  it('converts BCRF heights to nanometres', async () => {
    const bytes = bcrfFixture()
    expect((await inspect(bcrfReader, 'height.bcrf', bytes)).values).toEqual([0, 1250, 0, 0, 0, 0])
  })
  it('leaves out FRT code 1 and the OPD bad pixel after scaling', async () => {
    const frt = frtFixture()
    new DataView(frt.buffer).setUint16(frt.length - 12, 1, true)
    const opd = opdFixture()
    new DataView(opd.buffer).setFloat32(140, 2 ** 127, true)
    for (const [bytes, name, maximum] of [
      [frt, 'a.frt', 5],
      [opd, 'a.opd', 2.5],
    ] as const) {
      const image = openImage(bytes, { name })
      expect((await image.statistics().table()).row(0)).toMatchObject({ finiteCount: 5, maximum })
    }
  })
  it('applies FRT vertical scale and reverses row order', async () => {
    const bytes = frtFixture()
    expect((await inspect(frtReader, 'x.frt', bytes)).values).toEqual([0, 5, 0, 0, 0, 2.5])
    await expect(inspect(frtReader, 'x.frt', bytes.slice(0, -1))).rejects.toThrow('cut off')
  })
  it('reads signed MDT heights with nonzero origin', async () => {
    const bytes = mdtFixture()
    expect((await inspect(mdtReader, 'x.mdt', bytes)).values).toEqual([
      -0.25, 0.5, 0.5, 0.5, 0.5, 0.5,
    ])
  })
  it('orients an MI scan-up buffer before reporting calibrated heights', async () => {
    const bytes = miFixture()
    expect((await inspect(miReader, 'x.mi', bytes)).values).toEqual([0, -10, 0, 0, 0, 0])
  })
  it.each(['BINARY', 'BINARY_32'])('keeps index axes for a compact MI %s header', async (kind) => {
    const compact = (extra = '') => {
      const header = text(
        `fileType Image\nxPixels 3\nyPixels 2\nscanSpeed 10\n${extra}bufferLabel Topography\nbufferUnit um\nbufferRange 2\nbufferLabel Deflection\nbufferRange 10\nbufferUnit V\ndata ${kind}\n`,
      )
      const size = kind === 'BINARY' ? 2 : 4
      const bytes = new Uint8Array(header.length + 12 * size)
      bytes.set(header)
      const view = new DataView(bytes.buffer, header.length)
      if (size === 2) {
        view.setInt16(0, 8192, true)
        view.setInt16(8, -16384, true)
      } else {
        view.setInt32(0, 536870912, true)
        view.setInt32(16, -1073741824, true)
      }
      return bytes
    }
    const bytes = compact()
    const { axes, values, descriptor } = await inspect(miReader, 'x.mi', bytes)
    expect(values).toEqual([0, -1, 0, 0.5, 0, 0])
    expect(axes.map((axis) => axis.coordinates.type)).toEqual(['index', 'index'])
    expect(axes[0]?.unit).toBeUndefined()
    expect(descriptor.components[0]?.unit).toBe('µm')
    await expect(inspect(miReader, 'x.mi', bytes.subarray(0, -1))).rejects.toThrow('MI')
    for (const extra of ['scanUp FALSE\n', 'xLength 0.01\n']) {
      await expect(inspect(miReader, 'x.mi', compact(extra))).rejects.toThrow('MI')
    }
  })
  it('reorders column-major OPD data with decreasing Y', async () => {
    const bytes = opdFixture()
    expect((await inspect(opdReader, 'x.opd', bytes)).values).toEqual([0.5, 1.5, 2.5, 0, 1, 2])
  })
  it('reads an OPDx raw height profile and validates nested lengths', async () => {
    const bytes = opdxFixture()
    expect((await inspect(opdxReader, 'x.opdx', bytes)).values).toEqual([-0.5, 0, 2.5])
    await expect(inspect(opdxReader, 'x.opdx', bytes.slice(0, -2))).rejects.toThrow()
  })
  it('requires PLU plane and header geometry to agree', async () => {
    const bytes = pluFixture()
    const v = new DataView(bytes.buffer)
    expect((await inspect(pluReader, 'x.plu', bytes)).values).toEqual([0, 0, 0, 0, -7.25, 0])
    v.setUint32(504, 1, true)
    await expect(inspect(pluReader, 'x.plu', bytes)).rejects.toThrow('PLU')
  })
  it('reads a PLU-X layer only when the dimensions match its byte length', async () => {
    const bytes = instrumentFile('layer.plux')
    expect((await inspect(pluxReader, 'layer.plux', bytes)).values).toEqual([0, 1, 2, 3, 4, 5])
    await expect(inspect(pluxReader, 'layer.plux', bytes.subarray(0, -10))).rejects.toThrow()
  })
  it('uses Keyence 32-bit counts and checks plane extents', async () => {
    const bytes = vkFixture()
    const v = new DataView(bytes.buffer)
    expect((await inspect(vkReader, 'x.vk4', bytes)).values[0]).toBe(8589934592)
    v.setUint32(36, 0xffffffff, true)
    await expect(inspect(vkReader, 'x.vk4', bytes)).rejects.toThrow('height plane')
  })
  it('keeps binary and ASCII SDF scales consistent', async () => {
    const xml =
      'aISO-1.0\nNumPoints=3\nNumProfiles=2\nCompression=0\nCheckType=0\nDataType=7\nXscale=1e-6\nYscale=2e-6\nZscale=0.5e-6\n*\n-1 1 3 5 7 9'
    const bytes = sdfFixture()
    for (const data of [text(xml), bytes])
      expect((await inspect(sdfReader, 'x.sdf', data)).values).toEqual([
        -0.5, 0.5, 1.5, 2.5, 3.5, 4.5,
      ])
  })
  it('selects the Olympus HEIGHT strip and applies its own Z scale', async () => {
    expect(
      (await inspect(lextReader, 'height.lext', instrumentFile('height.lext'))).values,
    ).toEqual([0, 0.5, 1, 1.5, 2, 2.5])
  })
  it('reads stored DATX heights with X horizontal', async () => {
    const doc = await datxReader.open(resource('surface.datx', instrumentFile('surface.datx')))
    const ds = await doc.openDataset('height')
    expect(await planeValues(ds, ['x', 'y'])).toEqual([-1, 2, 4, 8, 13, 33])
    expect(ds.descriptor.noDataValue).toBeUndefined()
    await doc.close?.()
  })

  it('reports the lateral resolution of a DATX surface as its pixel size', async () => {
    const data = instrumentFile('surface-placed.datx')
    const doc = await datxReader.open(resource('surface-placed.datx', data))
    expect(doc.datasets[0]?.descriptor.axes).toMatchObject([
      { id: 'y', length: 2, unit: 'm', coordinates: { type: 'linear', origin: 0, step: 2.5e-6 } },
      { id: 'x', length: 3, unit: 'm', coordinates: { type: 'linear', origin: 0, step: 2.5e-6 } },
    ])
    expect(doc.datasets[0]?.descriptor.components[0]?.unit).toBe('nm')
    await doc.close?.()
  })
  it('reads the Unit attribute on a DATX surface', async () => {
    const data = Uint8Array.from(instrumentFile('surface.datx'))
    const v = new DataView(data.buffer)
    // Add a scalar fixed length string to the free space at the end of the object header.
    const at = 0x3b8
    v.setUint16(0x322, 6, true)
    v.setUint16(at - 8, 12, true)
    v.setUint16(at - 6, 48, true)
    data.set([1, 0, 5, 0, 8, 0, 8, 0], at)
    data.set(text('Unit'), at + 8)
    data.set([0x13, 0, 0, 0, 16, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], at + 16)
    data.set(text('NanoMeters'), at + 32)
    v.setUint16(at + 50, 64, true)
    const doc = await datxReader.open(resource('surface.datx', data))
    expect((await doc.openDataset('height')).descriptor.components[0]?.unit).toBe('nm')
    await doc.close?.()
  })
  it('uses the No Data value of a Zygo DATX surface', async () => {
    const data = Uint8Array.from(instrumentFile('surface.datx'))
    const view = new DataView(data.buffer)
    // Put an attribute in the unused 120 byte message at the end of the surface header.
    const message = 0x3b0
    expect([view.getUint16(message, true), view.getUint16(message + 2, true)]).toEqual([0, 120])
    view.setUint16(0x322, 6, true)
    view.setUint16(message, 12, true)
    view.setUint16(message + 2, 64, true)
    const at = message + 8
    data[at] = 1
    view.setUint16(at + 2, 8, true)
    view.setUint16(at + 4, 20, true)
    view.setUint16(at + 6, 16, true)
    data.set(new TextEncoder().encode('No Data'), at + 8)
    data.copyWithin(at + 16, 0x368, 0x368 + 20)
    // A list with one number, as the instrument software writes it.
    data.set([1, 1], at + 40)
    view.setUint32(at + 48, 1, true)
    view.setFloat64(at + 56, Number.MAX_VALUE, true)
    view.setUint16(at + 64 + 2, 48, true)
    // The first and the last height were not measured.
    view.setFloat64(0x800, Number.MAX_VALUE, true)
    view.setFloat64(0x828, Number.MAX_VALUE, true)

    const image = await openImage(data, { name: 'surface.datx' })
    expect((await image.statistics().table()).row(0)).toMatchObject({
      count: 6,
      finiteCount: 4,
      minimum: 2,
      maximum: 13,
      mean: 6.75,
    })
    const empty = image.region({ x: 0, y: 0, width: 1, height: 1 }).statistics()
    expect((await empty.table()).row(0)).toMatchObject({ finiteCount: 0, mean: Number.NaN })
  })
})
