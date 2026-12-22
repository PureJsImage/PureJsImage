import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { extract, inspect } from '../src/inspect/index.ts'
import { extract as extractPath, inspect as inspectPath } from '../src/inspect/node.ts'

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
// Each array holds 4 by 2 bytes in two chunks of 2 by 2. Only the right chunk is written.
const stores = [
  {
    format: 'N5',
    name: 'attributes.json',
    metadata: json({
      dimensions: [4, 2],
      blockSize: [2, 2],
      dataType: 'uint8',
      compression: { type: 'raw' },
    }),
    chunk: '1/0',
    missing: '0/0',
    data: Uint8Array.of(0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 5, 6, 7, 8),
    axes: ['x', 'y'] as const,
    fill: 0,
  },
  {
    format: 'Zarr v2',
    name: '.zarray',
    metadata: json({
      zarr_format: 2,
      shape: [2, 4],
      chunks: [2, 2],
      dtype: '|u1',
      compressor: null,
      fill_value: 9,
      order: 'C',
      filters: null,
    }),
    chunk: '0.1',
    missing: '0.0',
    data: Uint8Array.of(5, 6, 7, 8),
    axes: ['dim1', 'dim0'] as const,
    fill: 9,
  },
  {
    format: 'Zarr v3',
    name: 'zarr.json',
    metadata: json({
      zarr_format: 3,
      node_type: 'array',
      shape: [2, 4],
      data_type: 'uint8',
      chunk_grid: { name: 'regular', configuration: { chunk_shape: [2, 2] } },
      chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
      fill_value: 9,
      codecs: [{ name: 'bytes' }],
      attributes: {},
    }),
    chunk: 'c/0/1',
    missing: 'c/0/0',
    data: Uint8Array.of(5, 6, 7, 8),
    axes: ['dim1', 'dim0'] as const,
    fill: 9,
  },
]

const folders: string[] = []
afterAll(() => Promise.all(folders.map((path) => rm(path, { recursive: true }))))
async function folder(files: Readonly<Record<string, Uint8Array>>) {
  const root = await mkdtemp(join(tmpdir(), 'store-chunks-'))
  folders.push(root)
  for (const [name, bytes] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true })
    await writeFile(join(root, name), bytes)
  }
  return root
}
/** The two stored rows, whatever the axis order of the export. */
const rows = ({ npy }: { npy: Uint8Array }) => [[...npy.slice(-8, -4)], [...npy.slice(-4)]]

describe('chunks that are not in the store', () => {
  it.each(stores)('$format metadata alone names the chunk that is missing', async (store) => {
    const { metadata, name, axes, missing } = store
    const inspection = await inspect(metadata, { name })
    expect(inspection).toMatchObject({ status: 'partial', code: 'MISSING_COMPANION' })
    expect(inspection.next).toBeUndefined()
    await expect(extract(metadata, { name, axes })).rejects.toThrow(
      `hunk ${missing} was not supplied`,
    )
    // More metadata does not make a store.
    const companions = [{ name: '.zattrs', input: json({}) }]
    await expect(extract(metadata, { name, axes, companions })).rejects.toThrow('was not supplied')
  })

  it.each(stores)('$format with its store reads an unwritten chunk as fill', async (store) => {
    const { metadata, name, axes, chunk, data, fill } = store
    const expected = [
      [fill, fill, 5, 6],
      [fill, fill, 7, 8],
    ]
    const companions = [{ name: chunk, input: data }]
    expect(await inspect(metadata, { name, companions })).toMatchObject({ status: 'open' })
    expect(rows(await extract(metadata, { name, axes, companions }))).toEqual(expected)
    const root = await folder({ [name]: metadata, [chunk]: data })
    expect(rows(await extractPath(join(root, name), { axes }))).toEqual(expected)
  })

  it('reads a Zarr folder without chunks as the declared fill value, and refuses N5', async () => {
    for (const { format, metadata, name, axes, missing } of stores) {
      const path = join(await folder({ [name]: metadata }), name)
      const { status, message } = await inspectPath(path)
      if (format === 'N5') {
        expect(status).toBe('partial')
        await expect(extractPath(path, { axes })).rejects.toThrow(`Chunk ${missing} is missing`)
      } else {
        expect([status, message]).toEqual([
          'open',
          'This store holds no chunks. Every sample has the fill value.',
        ])
        expect(rows(await extractPath(path, { axes })).flat()).toEqual(Array(8).fill(9))
      }
    }
  })
})
