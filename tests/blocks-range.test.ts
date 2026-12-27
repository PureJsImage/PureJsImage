import { expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { npyFile } from './helpers/engine-job.ts'
import { createNetCdfClassicFixture } from './helpers/netcdf-classic-fixture.ts'

it('keeps an empty color cell missing when measuring gray', async () => {
  const file = npyFile(
    [1, 4, 3],
    Float64Array.from({ length: 12 }, (_, i) => (i < 6 ? NaN : 7)),
  )
  const reduced = openImage(file, {
    kind: 'color',
    axes: ['axis1', 'axis0'],
    at: { axis2: 'all' },
  }).resize({ width: 2 })
  expect((await reduced.pixels()).data.slice(0, 3)).toEqual(new Float64Array(3).fill(NaN))
  expect((await reduced.gray().statistics().table()).row(0)).toMatchObject({
    finiteCount: 1,
    mean: 7,
  })
})

it('reports an overflowing sum instead of an empty cell', async () => {
  const file = npyFile(2, Float64Array.of(1e308, 1e308))
  await expect(openImage(file).resize({ width: 1 }).pixels()).rejects.toThrow(
    /sum exceeds.*Rescale/u,
  )
})

it('uses exact half pixels for labels and box edges', async () => {
  const labels = npyFile(
    26,
    Uint16Array.from({ length: 26 }, (_, i) => i + 1),
  )
  expect(
    (await openImage(labels, { kind: 'labels' }).resize({ width: 23 }).pixels()).data[11],
  ).toBe(14)
  const spike = npyFile(34, new Float32Array(34).fill(100, 25, 26))
  const { data } = await openImage(spike).resize({ width: 28 }).pixels()
  expect(data[21]).toBe(0)
  expect(data[20]).toBe(50)
})

it.each([
  ['short', 1e38, 0],
  ['short', 1e-50, 0],
  ['short', 1e-35, -1e-35 + 1e-50],
  ['float', 2, 0],
  ['float', 0.5, 0],
] as const)('keeps the full range of %s times %s plus %s', async (type, scale, offset) => {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'y', length: 1 },
      { name: 'x', length: 2 },
    ],
    variables: [
      {
        name: 'data',
        type,
        dimensions: ['y', 'x'],
        values: [1, 4],
        attributes: [
          { name: 'scale_factor', type: 'double', values: [scale] },
          { name: 'add_offset', type: 'double', values: [offset] },
        ],
      },
    ],
  })
  if (!bytes) throw Error('missing data')
  const image = openImage(bytes, { name: 'values.nc', stored: false })
  expect((await image.pixels()).data).toEqual(Float64Array.of(scale + offset, 4 * scale + offset))
  const view = await image.view({ tileSize: 64 })
  try {
    expect((await view.tile({ level: 0, x: 0, y: 0 })).pixels().data).toBeInstanceOf(Float64Array)
  } finally {
    await view.close()
  }
})

it('keeps a lookup coordinate with the label at an exact half pixel', async () => {
  const values = Array.from({ length: 26 }, (_, i) => i + 1)
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'y', length: 1 },
      { name: 'x', length: 26 },
    ],
    variables: [
      { name: 'x', type: 'short', dimensions: ['x'], values: values.map((n) => n * n) },
      { name: 'data', type: 'short', dimensions: ['y', 'x'], values },
    ],
  })
  if (!bytes) throw Error('Missing samples')
  const p = await openImage(bytes, { kind: 'labels', name: 'labels.nc' })
    .resize({ width: 23 })
    .pixels()
  expect(p.data[11]).toBe(14)
  const c = p.axes[0]?.coordinates
  expect(c?.type === 'lookup' && c.values[11]).toBe(196)
})

it('uses float64 for all three packed planes when their range needs it', async () => {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'z', length: 3 },
      { name: 'y', length: 1 },
      { name: 'x', length: 2 },
    ],
    variables: [
      {
        name: 'data',
        type: 'short',
        dimensions: ['z', 'y', 'x'],
        values: [1, 2, 3, 4, 5, 6],
        attributes: [{ name: 'scale_factor', type: 'double', values: [1e-50] }],
      },
    ],
  })
  if (!bytes) throw Error('Missing samples')
  const image = openImage(bytes, {
    name: 'planes.nc',
    kind: 'color',
    axes: ['x', 'y'],
    at: { z: 'all' },
    stored: false,
  })
  expect((await image.pixels()).data).toEqual(
    Float64Array.from([1, 3, 5, 2, 4, 6], (v) => v * 1e-50),
  )
})
