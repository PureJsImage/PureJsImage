import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createGeneratedAttributeMessage } from '../benchmark/hdf5/generated-attribute-fixture.ts'
import {
  createGeneratedContiguousLayoutMessage,
  createGeneratedDataspaceMessage,
  createGeneratedIntegerDatatypeMessage,
} from '../benchmark/hdf5/generated-dataset-fixture.ts'
import { createGeneratedHdf5Fixture } from '../benchmark/hdf5/generated-fixture.ts'
import { createGeneratedVersion2ObjectHeader } from '../benchmark/hdf5/generated-object-fixture.ts'
import { inlineTable } from '../src/analysis/measurements/inline.ts'
import { openImage } from '../src/blocks/node.ts'
import { npyFile } from './helpers/engine-job.ts'
import { zarrV3ArrayMetadata } from './helpers/zarr-metadata-fixtures.ts'

const max = (1n << 64n) - 1n
function hdf5(width = 3) {
  const { bytes, rootObjectOffset } = createGeneratedHdf5Fixture({ version: 2, fileBytes: 8192 })
  const datatype = createGeneratedIntegerDatatypeMessage({ byteLength: 8 })
  const space = (...dimensions: bigint[]) =>
    createGeneratedDataspaceMessage({ version: 2, lengthSize: 8, dimensions })
  const attribute = (name: string, n: bigint) => {
    const data = new Uint8Array(8)
    new DataView(data.buffer).setBigUint64(0, n, true)
    return {
      type: 12,
      data: createGeneratedAttributeMessage({
        version: 3,
        name,
        datatype,
        dataspace: space(1n),
        data,
      }),
    }
  }
  bytes.set(
    createGeneratedVersion2ObjectHeader([
      { type: 1, data: space(1n, BigInt(width)) },
      { type: 3, data: datatype },
      {
        type: 8,
        data: createGeneratedContiguousLayoutMessage({
          version: 4,
          offsetSize: 8,
          lengthSize: 8,
          dimensions: [],
          address: 4096n,
          storageBytes: 8n * BigInt(width),
        }),
      },
      attribute('_FillValue', max),
      attribute('scale_factor', 2n),
      attribute('add_offset', 1n),
    ]),
    rootObjectOffset,
  )
  const view = new DataView(bytes.buffer, 4096)
  for (const [i, n] of [max, 2n, 3n].entries()) view.setBigUint64(8 * i, n, true)
  return bytes
}
it('applies an HDF5 fill marker before scale and offset', async () => {
  const data = hdf5()
  const result = await openImage(data).statistics().table()
  expect(result.row(0)).toMatchObject({ finiteCount: 2, min: 5, max: 7, mean: 6 })
  expect(result.report).not.toContain('calculates in float64')
  const saved = await openImage(data, { stored: true }).file({ format: 'npy' })
  expect(saved.report).toContain(String(max))
  expect(saved.report).not.toContain(String(Number(max)))
  expect((await openImage(saved.bytes).pixels()).data[0]).toBe(max)
  expect((await openImage(data, { stored: true }).statistics().table()).row(0)).toMatchObject({
    min: 2,
    max: 3,
  })
})

it('leaves the full marker out of averages in a smaller level', async () => {
  const result = await openImage(hdf5(257), { stored: true }).file({ format: 'ome-zarr' })
  expect(result.report).toContain(String(max))
  const level = await openImage(result.bytes, {
    name: 'image.zarr.zip',
    level: 1,
    stored: true,
  }).pixels()
  expect(level.data[0]).toBe(2n)
})

it('reads the digits of a Zarr fill and subtracts the offset before rounding', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'packed-'))
  try {
    const dir = join(folder, 'image.zarr')
    await mkdir(join(dir, 'c', '0'), { recursive: true })
    const raw = zarrV3ArrayMetadata({
      shape: [1, 6],
      fillValue: 99999,
      chunkShape: [1, 3],
      dataType: 'uint64',
      dimensionNames: ['y', 'x'],
      attributes: { _FillValue: 'marker', scale_factor: 0.5, add_offset: -(2 ** 62) },
    })
    await writeFile(
      join(dir, 'zarr.json'),
      new TextDecoder().decode(raw).replace('"marker"', String(max)).replace('99999', String(max)),
    )
    const data = new Uint8Array(24)
    const view = new DataView(data.buffer)
    for (const [i, n] of [max, (1n << 63n) + 1n, (1n << 63n) + 4n].entries())
      view.setBigUint64(i * 8, n, true)
    await writeFile(join(dir, 'c', '0', '0'), data)
    const result = await openImage(dir).statistics().table()
    expect(result.row(0)).toMatchObject({ finiteCount: 2, min: 0.5, max: 2, mean: 1.25 })
    expect(result.exact).toBe(true)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('prints the exact extrema and whole mean in the inline run command', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'numbers-'))
  try {
    const file = join(folder, 'input.npy')
    await writeFile(file, npyFile(3, BigUint64Array.of(1n << 63n, 2n, 3n, 4n, 5n, 2000n)))
    const program = JSON.stringify({ version: 1, steps: [{ statistics: {} }] })
    const result = await inlineTable([program, file], new AbortController().signal)
    expect(result).toMatchObject({
      exact: false,
      rows: [{ min: 2, max: '9223372036854775808', mean: '1537228672809129637' }],
    })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
