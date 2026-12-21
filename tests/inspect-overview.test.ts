import { expect, it } from 'vitest'
import { extract, openInspection, preview, readPoint } from '../src/inspect/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { zarrV3ArrayMetadata, zarrV3GroupMetadata } from './helpers/zarr-metadata-fixtures.ts'

function pyramid() {
  const shapes = [
    [49, 65],
    [25, 33],
    [13, 17],
  ] as const
  const input = zarrV3GroupMetadata({
    ome: {
      version: '0.5',
      multiscales: [
        {
          axes: [
            { name: 'y', type: 'space' },
            { name: 'x', type: 'space' },
          ],
          datasets: shapes.map((_, level) => ({
            path: String(level),
            coordinateTransformations: [{ type: 'scale', scale: [2 ** level, 2 ** level] }],
          })),
        },
      ],
    },
  })
  const companions = shapes.flatMap(([height, width], level) => [
    {
      name: `${level}/zarr.json`,
      input: zarrV3ArrayMetadata({
        shape: [height, width],
        chunkShape: [12, width],
        dimensionNames: ['y', 'x'],
      }),
    },
    ...Array.from({ length: Math.ceil(height / 12) }, (_, row) => ({
      name: `${level}/c/${row}/0`,
      input: Uint8Array.from(
        { length: 12 * width },
        (_, i) => level * 80 + row * 12 + Math.floor(i / width) + (i % width),
      ),
    })),
  ])
  return { input, options: { name: 'zarr.json', reader: 'ome-zarr', companions } }
}

it('reads each intersecting chunk once and samples the same pixel centers within the budget', async () => {
  const { input, options } = pyramid()
  const session = await openInspection(input, { ...options, limits: { maxWorkingBytes: 1500 } })
  try {
    const result = await session.preview({
      level: 0,
      region: { x: 2, y: 2, width: 63, height: 47 },
      width: 8,
      height: 6,
    })
    expect(result.display).toMatchObject({ sampling: 'nearest', min: 10, max: 106, samples: 48 })
    expect(result.reads).toMatchObject({ reads: 4, bytes: 4 * 12 * 65 })
    const centers = encodeGsf({
      width: 8,
      height: 6,
      xReal: 1,
      yReal: 1,
      values: Float32Array.from({ length: 48 }, (_, i) => 10 + 8 * (Math.floor(i / 8) + (i % 8))),
    })
    expect(result.bytes).toEqual((await preview(centers)).bytes)
  } finally {
    await session.close()
  }
})

it('splits chunks when the working limit fits only part of a band', async () => {
  const { input, options } = pyramid()
  const grid = { ...options, level: 0, width: 16, height: 12 }
  const partial = await preview(input, { ...grid, limits: { maxWorkingBytes: 3000 } })
  const full = await preview(input, { ...grid, limits: { maxWorkingBytes: 4000 } })
  expect(full.reads.reads).toBe(4)
  expect(partial.reads.reads).toBe(8)
  expect(partial.bytes).toEqual(full.bytes)
  await expect(
    preview(input, { ...grid, limits: { maxWorkingBytes: 2560 } }),
  ).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
})

it('maps a full-resolution edge crop into the smallest sufficient level and reports both rectangles', async () => {
  const { input, options } = pyramid()
  const region = { x: 32, y: 16, width: 33, height: 33 }
  const result = await preview(input, { ...options, region, width: 16, height: 16 })
  const local = { x: 16, y: 8, width: 17, height: 17 }
  expect(result.selection).toMatchObject({ level: 1, region: local, fullResolutionRegion: region })
  const explicit = await preview(input, {
    ...options,
    region: local,
    level: 1,
    width: 16,
    height: 16,
  })
  expect(result.bytes).toEqual(explicit.bytes)
  expect(explicit.selection?.region).toEqual(local)
  expect(
    (await preview(input, { ...options, region, width: 8, height: 16 })).selection,
  ).toMatchObject({ level: 2, region: { x: 8, y: 4, width: 9, height: 9 } })
  expect(
    (await preview(input, { ...options, region, width: 17, height: 17 })).selection?.level,
  ).toBe(1)
  expect(
    (await preview(input, { ...options, region, width: 18, height: 18 })).selection?.level,
  ).toBe(0)
  await expect(
    preview(input, { ...options, region: { ...region, x: 33 }, width: 4, height: 4 }),
  ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect((await extract(input, { ...options, region })).selection).toMatchObject({
    level: 0,
    region,
  })
  expect(await readPoint(input, { ...options, x: 64, y: 48 })).toMatchObject({
    value: 112,
    selection: { level: 0 },
  })
  expect(await readPoint(input, { ...options, level: 1, x: 32, y: 24 })).toMatchObject({
    value: 136,
    selection: { level: 1 },
  })
})

it('keeps skipping unneeded rows of contiguous GSF and ENVI planes', async () => {
  const width = 128
  const height = 128
  const options = { width: 4, height: 4, limits: { maxWorkingBytes: 1024 } }
  const gsf = encodeGsf({
    width,
    height,
    values: new Float32Array(width * height),
    xReal: 1,
    yReal: 1,
  })
  expect((await preview(gsf, options)).reads).toMatchObject({ reads: 4, bytes: 4 * width * 4 })
  const header = new File(
    [
      'ENVI\nsamples = 128\nlines = 128\nbands = 2\nheader offset = 0\nfile type = ENVI Standard\ndata type = 2\ninterleave = bsq\nbyte order = 0\n',
    ],
    'pair.hdr',
  )
  const payload = new File([new Uint8Array(width * height * 4)], 'pair.bin')
  expect(
    (await preview(header, { ...options, channel: 0, companions: [payload] })).reads,
  ).toMatchObject({ reads: 4, bytes: 4 * width * 2 })
})

it('fits the original aspect ratio even when rounding the projected edges adds a row', async () => {
  const { input, options } = pyramid()
  const region = { x: 0, y: 1, width: 31, height: 31 }
  const result = await preview(input, { ...options, region, width: 15, height: 15 })
  expect(result).toMatchObject({
    width: 15,
    height: 15,
    selection: { level: 1, region: { x: 0, y: 0, width: 16, height: 17 } },
  })
})
