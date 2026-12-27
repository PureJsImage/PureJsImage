import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { tiffCodec } from '../src/codec-entries/tiff.ts'
import { createImageLibrary } from '../src/index.ts'
import { discover } from '../src/inspect/discover.ts'
import { extract, inspect, openInspection, preview, readPoint } from '../src/inspect/index.ts'
import { acquire } from '../src/inspect/inspect.ts'
import { selectedDataset } from '../src/inspect/selection.ts'
import { getScientificDatasetIdentity, resolveNumericTileSource } from '../src/scientific/index.ts'
import { jpegWithExifOrientation } from './helpers/jpegxl-untagged-input.ts'
import { createNetCdfClassicFixture } from './helpers/netcdf-classic-fixture.ts'
import { rmfBytes } from './helpers/rmf.ts'
import { tiledGeoTiff } from './helpers/stac-cog.ts'

const library = createImageLibrary([jpegCodec, pngCodec, tiffCodec])
const pixels = async (bytes: Uint8Array) =>
  (await (await library.open(bytes)).convertPixelFormat({ format: 'rgb8' }).toRaw()).data

// One strip per page. Palette entries 1 and 2 are red and green.
function tiff(bits: number, photometric: number, ...pages: number[][]) {
  return makeTiff({ bits, photometric, pages })
}

function makeTiff({
  bits = 8,
  photometric = 1,
  pages,
  width = 2,
  height = 1,
  orientation = 1,
  dpi = false,
  description,
  position = false,
  alpha = false,
  subsampled = false,
}: {
  bits?: number
  photometric?: number
  pages: number[][]
  width?: number
  height?: number
  orientation?: number
  dpi?: boolean
  description?: string | Uint8Array
  position?: boolean
  alpha?: boolean
  subsampled?: boolean
}) {
  const channels =
    photometric === 5 ? 4 : [2, 6, 8].includes(photometric) ? (alpha ? 4 : 3) : alpha ? 2 : 1
  const bytes = new Uint8Array(2304 + pages.length * 16)
  const view = new DataView(bytes.buffer)
  const short = (at: number, n: number) => view.setUint16(at, n, true)
  const long = (at: number, n: number) => view.setUint32(at, n, true)
  bytes.set([73, 73, 42, 0, 8])
  for (const [i, samples] of pages.entries()) {
    const start = 8 + i * 256
    let offset = start + 2
    function tag(id: number, value: number, count = 1, type = 3) {
      short(offset, id)
      short(offset + 2, type)
      long(offset + 4, count)
      long(offset + 8, value)
      offset += 12
    }
    tag(256, width)
    tag(257, height)
    tag(258, channels > 2 ? 524 : channels === 2 ? bits * 65537 : bits, channels)
    tag(259, 1)
    tag(262, photometric)
    if (description) {
      const data =
        typeof description === 'string' ? new TextEncoder().encode(`${description}\0`) : description
      tag(270, 2090, data.length, 2)
      bytes.set(data, 2090)
    }
    tag(273, 2304 + i * 16, 1, 4)
    tag(274, orientation)
    tag(277, channels)
    tag(278, height)
    tag(279, samples.length, 1, 4)
    if (dpi) {
      long(536, 400)
      long(540, 1)
      tag(282, 536, 1, 5)
      tag(283, 536, 1, 5)
      if (position) tag(286, 536, 1, 5)
      tag(296, 2)
    }
    if (photometric === 3) tag(320, 552, 768)
    if (alpha) tag(338, 2)
    if (photometric === 6 && !subsampled) tag(530, 65537, 2)
    if (bits === 32) tag(339, 3)
    short(start, (offset - start - 2) / 12)
    if (i + 1 < pages.length) long(offset, start + 256)
    bytes.set(samples, 2304 + i * 16)
  }
  for (let c = 0; c < channels; c++) short(524 + c * 2, bits)
  short(552 + 2, 65535)
  short(552 + 512 + 4, 65535)
  return bytes
}

const text = (value: string) => new TextEncoder().encode(value)
const box = (type: string, ...data: number[]) => [0, 0, 0, data.length + 8, ...text(type), ...data]

// A one-pixel reversible gray JP2. An empty packet gives the unsigned midpoint.
function jp2(depth: number, signed = false) {
  const precision = depth - 1 + (signed ? 128 : 0)
  const one = [0, 0, 0, 1]
  const zero = [0, 0, 0, 0]
  const size = [...one, ...one, ...zero, ...zero]
  const siz = [255, 81, 0, 41, 0, 0, ...size, ...size, 0, 1, precision, 1, 1]
  const cod = [255, 82, 0, 12, 0, 0, 0, 1, 0, 0, 4, 4, 0, 1]
  const qcd = [255, 92, 0, 4, 64, depth * 8]
  const tile = [255, 144, 0, 10, 0, 0, 0, 0, 0, 15, 0, 1, 255, 147, 0]
  return Uint8Array.of(
    ...box('jP  ', 13, 10, 135, 10),
    ...box('ftyp', ...text('jp2 '), ...zero, ...text('jp2 ')),
    ...box(
      'jp2h',
      ...box('ihdr', ...one, ...one, 0, 1, precision, 7, 0, 0),
      ...box('colr', 1, 0, 0, 0, 0, 0, 17),
    ),
    ...box('jp2c', 255, 79, ...siz, ...cod, ...qcd, ...tile, 255, 217),
  )
}

describe('picture and data inspection', () => {
  it('refuses a TIFF strip that starts in its own directory', async () => {
    const bytes = makeTiff({ pages: [[1, 2, 3, 4]], width: 2, height: 2 })
    new DataView(bytes.buffer).setUint32(10 + 5 * 12 + 8, 8, true)
    await expect(openImage(bytes).pixels()).rejects.toThrow(/overlaps.*directory/i)
  })
  it('reports the scale of four-bit gray JP2', async () => {
    for (const options of [{}, { reader: 'purejsimage/jp2' }]) {
      const table = await openImage(jp2(4), options).statistics().table()
      expect(table.row(0).mean).toBe(136)
      expect(table.report).toContain('multiplied by 17')
    }
  })

  it('keeps JP2 measurements at their declared precision', async () => {
    for (let bits = 9; bits <= 16; bits++) {
      for (const signed of [false, true]) {
        const input = jp2(bits, signed)
        const value = signed ? 0 : 2 ** (bits - 1)
        expect((await inspect(input)).datasets[0]?.sampleType).toBe(signed ? 'int16' : 'uint16')
        expect((await readPoint(input, { x: 0, y: 0 })).value).toBe(value)
        expect((await openImage(input).statistics().table()).row(0).mean).toBe(value)
      }
    }
  })

  it('uses TIFF colors for display and preserves palette indices for measurements', async () => {
    const input = tiff(8, 3, [1, 2])
    const session = await openInspection(input)
    try {
      expect(session.inspection).toMatchObject({
        reader: { id: 'purejsimage/codecs/tiff', version: '2' },
        image: { width: 2, height: 1 },
        datasets: [{ operations: ['preview', 'point', 'extract'] }],
      })
      const full = await session.preview()
      expect(full.display?.method).toBe('image')
      expect([...(await pixels(full.bytes))]).toEqual([255, 0, 0, 0, 255, 0])
      expect((await session.readPoint({ x: 1, y: 0 })).value).toBe(2)
      expect(await session.extract()).toMatchObject({ npy: (await extract(input)).npy })
      await expect(session.extract({ dataset: 1 })).rejects.toThrow('This file has 1 dataset')
      expect(await session.preview({ palette: 'viridis' })).toMatchObject({
        reader: 'purejsimage/tiff',
        display: { method: 'percentile', palette: 'viridis' },
      })
      expect((await session.preview()).bytes).toEqual(full.bytes)
    } finally {
      await session.close()
    }
    expect([...(await extract(input)).npy.slice(-2)]).toEqual([1, 2])
  })

  it.each([1, 2])('shows %i-bit WhiteIsZero through the image codec', async (bits) => {
    const input = tiff(bits, 0, [bits === 1 ? 64 : 48])
    expect(await inspect(input)).toMatchObject({
      status: 'open',
      image: { bitDepth: bits },
      datasets: [{ operations: bits === 1 ? ['preview', 'point', 'extract'] : ['preview'] }],
    })
    expect([...(await pixels((await preview(input)).bytes))]).toEqual([255, 255, 255, 0, 0, 0])
    if (bits === 1)
      expect([...(await extract(input, { reader: 'tiff' })).npy.slice(-2)]).toEqual([0, 1])
    else expect((await inspect(input, { reader: 'tiff' })).code).toBe('UNSUPPORTED_PROFILE')
  })

  it.each([
    { bits: 1, photometric: 0, samples: [64] },
    { bits: 2, photometric: 1, samples: [48] },
    { bits: 8, photometric: 3, samples: [1, 2] },
  ])(
    'opens $bits-bit photometric $photometric with plain scan DPI',
    async ({ bits, photometric, samples }) => {
      const input = makeTiff({ bits, photometric, dpi: true, pages: [samples] })
      expect(await inspect(input)).toMatchObject({ status: 'open', image: { bitDepth: bits } })
      expect(await pixels((await preview(input)).bytes)).toEqual(await pixels(input))
    },
  )

  it('keeps calibrated gray, RGB, positioned and ImageJ pages on the scientific route', async () => {
    for (const input of [
      makeTiff({ dpi: true, pages: [[5, 12]] }),
      makeTiff({ dpi: true, photometric: 2, pages: [[1, 2, 3, 4, 5, 6]] }),
      makeTiff({ dpi: true, photometric: 3, position: true, pages: [[1, 2]] }),
      makeTiff({
        dpi: true,
        photometric: 3,
        description: 'ImageJ=1.54f\nunit=um\n',
        pages: [[1, 2]],
      }),
    ]) {
      const report = await inspect(input)
      expect(report).toMatchObject({ status: 'open', reader: { id: 'purejsimage/tiff' } })
      expect(report.image).toBeUndefined()
    }
    const stack = makeTiff({
      bits: 1,
      dpi: true,
      description: 'ImageJ=1.54f\nimages=2\nslices=2\n',
      pages: [[64], [128]],
    })
    expect(await inspect(stack)).toMatchObject({
      status: 'open',
      reader: { id: 'purejsimage/tiff' },
    })
  })

  // ImageJ writes the micro sign as a Java escape.
  it.each(['\\u00B5m', 'um', 'micron', '\u00b5m', '\u03bcm'])(
    'reads the ImageJ unit %s as micrometers',
    async (unit) => {
      const description = `ImageJ=1.54f\nunit=${unit}\n`
      const { datasets } = await inspect(makeTiff({ dpi: true, description, pages: [[1, 2]] }))
      expect(datasets[0]?.axes.map((axis) => axis.unit)).toEqual(['\u00b5m', '\u00b5m'])
    },
  )

  it('reads a description with one byte for each character', async () => {
    const description = Buffer.from('ImageJ=1.38x\nunit=\u00b5m\n\0', 'latin1')
    const { datasets } = await inspect(makeTiff({ dpi: true, description, pages: [[1, 2]] }))
    expect(datasets[0]?.axes.map((axis) => axis.unit)).toEqual(['\u00b5m', '\u00b5m'])
  })

  it.each([
    { name: 'CMYK', photometric: 5, samples: [0, 0, 0, 0, 255, 0, 0, 0] },
    { name: 'Lab', photometric: 8, samples: [128, 0, 0, 255, 0, 0] },
    { name: 'YCbCr', photometric: 6, samples: [76, 85, 255, 29, 255, 107] },
    { name: 'gray with alpha', photometric: 1, samples: [5, 255, 200, 127] },
  ])(
    'shows $name through the codec and retains original components',
    async ({ photometric, samples }) => {
      const input = makeTiff({
        photometric,
        pages: [samples],
        dpi: photometric !== 6,
        alpha: photometric === 1,
      })
      const result = await preview(input)
      const raw = async (bytes: Uint8Array) => (await (await library.open(bytes)).toRaw()).data
      expect(await raw(result.bytes)).toEqual(await raw(input))
      expect(await inspect(input)).toMatchObject({
        reader: { id: 'purejsimage/codecs/tiff', version: '2' },
        datasets: [{ operations: ['preview', 'extract'] }],
      })
      expect([...(await extract(input)).npy.slice(-samples.length)]).toEqual(samples)
    },
  )

  it('does not offer per-pixel triples for chroma shared by a 2 by 2 YCbCr block', async () => {
    const input = makeTiff({
      photometric: 6,
      height: 2,
      subsampled: true,
      pages: [[76, 80, 84, 88, 85, 255]],
    })
    expect(await pixels((await preview(input)).bytes)).toEqual(await pixels(input))
    await expect(extract(input, { reader: 'tiff' })).rejects.toThrow()
    expect((await inspect(input)).datasets[0]?.operations).toEqual(['preview'])
  })

  it('shows packed 12-bit RGB without claiming a native reader', async () => {
    const input = makeTiff({
      bits: 12,
      photometric: 2,
      pages: [[255, 240, 0, 0, 0, 0, 255, 240, 0]],
    })
    expect(await inspect(input)).toMatchObject({
      status: 'open',
      image: { bitDepth: 12 },
      datasets: [{ operations: ['preview'] }],
    })
    expect(await pixels((await preview(input)).bytes)).toEqual(await pixels(input))
  })

  it('keeps readable indices when the picture codec rejects a missing color map', async () => {
    const input = tiff(8, 3, [1, 2])
    // Remove the final ColorMap entry from the directory.
    new DataView(input.buffer).setUint16(8, 10, true)
    input.fill(0, 10 + 10 * 12, 14 + 10 * 12)
    expect((await readPoint(input, { x: 1, y: 0 })).value).toBe(2)
    expect([...(await extract(input)).npy.slice(-2)]).toEqual([1, 2])
  })

  it('keeps native samples available when the photo exceeds the preview budget', async () => {
    const input = tiff(8, 1, [1, 2])
    const limits = { maxPixels: 1 }
    expect(await inspect(input, { limits })).toMatchObject({
      status: 'open',
      datasets: [{ operations: ['point', 'extract'] }],
    })
    expect((await readPoint(input, { limits, x: 1, y: 0 })).value).toBe(2)
  })

  it('keeps RGB triples extractable without promising scalar points', async () => {
    const input = tiff(8, 2, [3, 4, 5, 6, 7, 8])
    expect(await inspect(input)).toMatchObject({
      image: { bitDepth: 8 },
      datasets: [{ operations: ['preview', 'extract'] }],
    })
    expect([...(await extract(input)).npy.slice(-6)]).toEqual([3, 4, 5, 6, 7, 8])
    expect([...(await pixels((await preview(input)).bytes))]).toEqual([3, 4, 5, 6, 7, 8])
  })

  it('preserves RGBA transparency and lists only supported native operations', async () => {
    const input = makeTiff({
      photometric: 2,
      alpha: true,
      pages: [[11, 22, 33, 255, 44, 55, 66, 127]],
    })
    expect(await inspect(input)).toMatchObject({
      image: { hasAlpha: true },
      datasets: [{ operations: ['preview', 'extract'] }],
    })
    const output = await library.open((await preview(input)).bytes)
    expect([...(await output.toRaw()).data]).toEqual([11, 22, 33, 255, 44, 55, 66, 127])
  })

  it('uses the selected TIFF page orientation for a displayed crop', async () => {
    const input = tiff(8, 1, [3, 7], [9, 12])
    // Set the second directory's Orientation tag to a clockwise quarter turn.
    new DataView(input.buffer).setUint16(8 + 256 + 2 + 6 * 12 + 8, 6, true)
    const region = { x: 0, y: 1, width: 1, height: 1 }
    const output = await preview(input, { frame: 1, region })
    expect(output.display).toMatchObject({ orientation: 6 })
    expect((await readPoint(input, { frame: 1, x: 0, y: 1 })).value).toBe(12)
    expect([...(await extract(input, { frame: 1, region })).npy.slice(-1)]).toEqual([12])
    expect([...(await pixels(output.bytes))]).toEqual([12, 12, 12])
  })

  it('selects TIFF pages with frame for picture and scalar operations', async () => {
    const input = tiff(8, 1, [3, 7], [9, 12])
    expect(await inspect(input)).toMatchObject({ image: { width: 2 }, datasets: [{ frames: 2 }] })
    const options = { frame: 1 }
    expect([...(await pixels((await preview(input, options)).bytes))]).toEqual([
      9, 9, 9, 12, 12, 12,
    ])
    expect((await readPoint(input, { ...options, x: 1, y: 0 })).value).toBe(12)
    expect([...(await extract(input, options)).npy.slice(-2)]).toEqual([9, 12])
    expect(await preview(input, { ...options, range: [0, 20] })).toMatchObject({
      reader: 'purejsimage/tiff',
      display: { palette: 'grayscale', method: 'explicit' },
    })
    await expect(preview(input, { frame: 2 })).rejects.toThrow()
  })

  it('leaves high precision, maps and explicit scientific readers on the data path', async () => {
    const map = tiledGeoTiff({
      width: 16,
      height: 16,
      tile: 16,
      bits: 8,
      transform: [10, 0, 200, 0, -10, 500],
      epsg: 32632,
      sample: () => 1,
    })
    for (const input of [map, tiff(16, 1, [1, 0, 2, 0]), tiff(32, 1, [0, 0, 0, 0, 0, 0, 0, 0])]) {
      const info = await inspect(input)
      expect(info.reader?.id).toBe('purejsimage/tiff')
      expect(info.image).toBeUndefined()
      expect(info.status).toBe('open')
    }
    const input = tiff(8, 1, [1, 2])
    expect(await preview(input, { reader: 'tiff' })).toMatchObject({
      reader: 'purejsimage/tiff',
      display: { method: 'percentile', palette: 'grayscale' },
    })
    expect((await readPoint(input, { x: 0, y: 0 })).value).toBe(1)
  })

  it('inspects a JP2 header without fetching the compressed tile', async () => {
    const header = jp2(8)
    // A zero-length box extends to EOF. The source refuses reads into the tile body.
    const box = new TextDecoder().decode(header).indexOf('jp2c') - 4
    header.fill(0, box, box + 4)
    const source = {
      size: 1_000_000,
      async read(offset: number, length: number) {
        if (offset + length > 2048) throw new Error('Read past discovery prefix')
        const bytes = new Uint8Array(2048)
        bytes.set(header)
        return bytes.subarray(offset, offset + length)
      },
    }
    expect(await inspect(source)).toMatchObject({
      status: 'open',
      image: { width: 1, height: 1 },
      reads: { bytes: 2048 },
    })
  })

  it('keeps map associations on the scientific JP2 route', async () => {
    const input = Uint8Array.of(...jp2(8), ...box('asoc', ...box('lbl ', ...text('gml.data'))))
    expect(await inspect(input)).toMatchObject({
      status: 'open',
      reader: { id: 'purejsimage/jp2' },
    })
  })

  it('uses JP2 header precision and keeps the scientific reader available', async () => {
    const input = jp2(8)
    expect(await inspect(input)).toMatchObject({
      status: 'open',
      reader: { id: 'purejsimage/codecs/jp2' },
      datasets: [{ operations: ['preview', 'point', 'extract'] }],
    })
    expect((await preview(input)).display?.method).toBe('image')
    expect((await readPoint(input, { x: 0, y: 0 })).value).toBe(128)
    expect([...(await extract(input)).npy.slice(-1)]).toEqual([128])
    expect((await preview(input, { range: [0, 255] })).reader).toBe('purejsimage/jp2')
    expect(await inspect(jp2(16))).toMatchObject({
      status: 'open',
      reader: { id: 'purejsimage/jp2' },
    })
  })
})

describe('displayed photo coordinates', () => {
  it('keeps rotated TIFF tiles intact after later reads and gives them their own identity', async () => {
    const pages = [[1, 2, 3, 4, 5, 6]]
    const open = async (orientation: number) =>
      selectedDataset(
        await acquire(makeTiff({ orientation, pages, width: 2, height: 3 }), {}, discover),
        {},
      )
    const upright = await open(1)
    const rotated = await open(3)
    const [x, y] = rotated.descriptor.axes
    const rows: number[][] = []
    const tiles = []
    for await (const tile of resolveNumericTileSource(rotated).readNumericTiles({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      resolutionLevel: 0,
      x: 0,
      y: 0,
      width: x?.length ?? 0,
      height: y?.length ?? 0,
    }))
      tiles.push(tile)
    for (const { data } of tiles) rows.push(Array.from(data, Number))
    expect(rows.flat()).toEqual([6, 5, 4, 3, 2, 1])
    expect(getScientificDatasetIdentity(rotated)?.datasetId).not.toBe(
      getScientificDatasetIdentity(upright)?.datasetId,
    )
  })

  it('orients native RGB triples without changing their component order', async () => {
    const input = makeTiff({ photometric: 2, orientation: 7, pages: [[1, 2, 3, 4, 5, 6]] })
    expect([...(await extract(input)).npy.slice(-6)]).toEqual([4, 5, 6, 1, 2, 3])
    expect([...(await extract(input, { reader: 'tiff' })).npy.slice(-6)]).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
  })

  it('reads a single rotated sample without allocating a second crop', async () => {
    const input = makeTiff({ orientation: 6, pages: [[1, 2]] })
    const limits = { maxWorkingBytes: 5 }
    expect((await readPoint(input, { limits, x: 0, y: 1 })).value).toBe(2)
    const region = { x: 0, y: 1, width: 1, height: 1 }
    expect([...(await extract(input, { limits, region })).npy.slice(-1)]).toEqual([2])
    await expect(extract(input, { limits: { maxWorkingBytes: 11 } })).rejects.toThrow(
      'maxWorkingBytes',
    )
  })

  it('uses displayed coordinates for explicit scalar previews too', async () => {
    const input = makeTiff({ orientation: 6, pages: [[1, 2]] })
    const region = { x: 0, y: 1, width: 1, height: 1 }
    expect(await pixels((await preview(input, { region, range: [0, 255] })).bytes)).toEqual(
      await pixels((await preview(input, { region })).bytes),
    )
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'reads displayed gray TIFF points for orientation %i',
    async (orientation) => {
      const input = makeTiff({
        width: 4,
        height: 3,
        orientation,
        pages: [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]],
      })
      const session = await openInspection(input)
      try {
        const { width, height, bytes } = await session.preview()
        const rgb = await pixels(bytes)
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const point = await session.readPoint({ x, y })
            expect(point.value).toBe(rgb[(y * width + x) * 3])
            expect(point.position.map((v) => v.index)).toEqual([x, y])
            expect(point.selection.region).toEqual({ x, y, width: 1, height: 1 })
          }
        expect(session.inspection.datasets[0]).toMatchObject({ width, height })
      } finally {
        await session.close()
      }
    },
  )

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'extracts displayed gray TIFF samples for orientation %i',
    async (orientation) => {
      const input = makeTiff({
        width: 4,
        height: 3,
        orientation,
        pages: [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]],
      })
      const { width, height, bytes } = await preview(input)
      const rgb = await pixels(bytes)
      for (const region of [
        { x: 0, y: 0, width, height },
        { x: width - 2, y: height - 1, width: 2, height: 1 },
      ]) {
        const { npy, sidecar, selection } = await extract(input, { region })
        const expected = []
        for (let y = region.y; y < region.y + region.height; y++)
          for (let x = region.x; x < region.x + region.width; x++)
            expected.push(rgb[(y * width + x) * 3])
        expect([...npy.slice(-expected.length)]).toEqual(expected)
        expect(selection.region).toEqual(region)
        expect(JSON.parse(sidecar)).toMatchObject({
          shape: [region.height, region.width],
          axes: [
            { id: 'y', start: region.y },
            { id: 'x', start: region.x },
          ],
          source: {
            reader: { id: 'purejsimage/tiff' },
            datasetId: orientation === 1 ? 'series-0' : `series-0#orientation=${orientation}`,
          },
        })
      }
    },
  )

  it.each([2, 3, 4, 5, 6, 7, 8])(
    'turns 16-bit samples like 8-bit samples for orientation %i',
    async (orientation) => {
      const size = { width: 2, height: 3, orientation }
      const samples = [10, 20, 30, 40, 50, 60]
      const byte = makeTiff({ ...size, pages: [samples] })
      const word = makeTiff({ ...size, bits: 16, pages: [samples.flatMap((v) => [v, v])] })
      const [picture] = (await inspect(byte)).datasets
      const [array] = (await inspect(word)).datasets
      const { width = 0, height = 0 } = picture ?? {}
      expect(array).toMatchObject({ width, height, orientation, sampleType: 'uint16' })
      const expected = [...(await extract(byte)).npy.slice(-6)]
      const { npy } = await extract(word)
      expect([...npy.slice(-12)]).toEqual(expected.flatMap((v) => [v, v]))
      const drawn = await preview(word, { range: [0, 65535] })
      expect(drawn).toMatchObject({ width, height })
      expect([...(await pixels(drawn.bytes))]).toEqual(expected.flatMap((v) => [v, v, v]))
      // A reader that the caller names keeps the stored order.
      const stored = await extract(word, { reader: 'tiff' })
      expect([...stored.npy.slice(-12)]).toEqual(samples.flatMap((v) => [v, v]))
    },
  )

  it('keeps the position of every sample of a turned scan', async () => {
    const pages = [[1, 0, 2, 0]]
    const input = makeTiff({ bits: 16, orientation: 8, dpi: true, position: true, pages })
    // The stored X axis starts at 400 inches and has 400 pixels per inch.
    const position = async (options: object, y: number) =>
      (await readPoint(input, { ...options, x: 0, y })).position
    expect(await position({}, 0)).toEqual([
      { axis: 'x', index: 0, coordinate: 0, unit: 'µm' },
      { axis: 'y', index: 0, coordinate: 10_160_063.5, unit: 'µm' },
    ])
    expect((await readPoint(input, { x: 0, y: 0 })).value).toBe(2)
    expect((await position({}, 1))[1]).toMatchObject({ index: 1, coordinate: 10_160_000 })
  })

  it('reads pages with different orientations as stored, and says so', async () => {
    const input = tiff(16, 1, [1, 0, 2, 0], [3, 0, 4, 0])
    new DataView(input.buffer).setUint16(8 + 256 + 2 + 6 * 12 + 8, 6, true)
    const { datasets, message } = await inspect(input)
    expect(datasets[0]).toMatchObject({ width: 2, height: 1 })
    expect(message).toContain('The pages have different Orientation tags')
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'crops the full preview for orientation %i',
    async (orientation) => {
      const width = 24,
        height = 16
      const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => i * 19)
      const jpeg = await library.fromRaw(data, { width, height, format: 'rgb8' }).jpeg().toBuffer()
      const input = jpegWithExifOrientation(jpeg, orientation)
      const full = await preview(input)
      const region = { x: full.width - 6, y: full.height - 4, width: 6, height: 4 }
      const cropped = await preview(input, { region })
      expect(cropped.selection?.region).toEqual(region)
      expect(full.selection?.region).toEqual({ x: 0, y: 0, width: full.width, height: full.height })
      const expected = await (await library.open(full.bytes)).crop(region).toRaw()
      expect(await pixels(cropped.bytes)).toEqual(expected.data)
    },
  )
})

describe('grids without a map position', () => {
  it('opens the arrays by index and says what is missing', async () => {
    const { bytes: input } = createNetCdfClassicFixture({
      version: 1,
      dimensions: ['y', 'x'].map((name, i) => ({ name, length: i ? 3 : 2 })),
      variables: [
        { name: 'depth', dimensions: ['y', 'x'], type: 'short', values: [1, 2, 3, 4, 5, 6] },
      ],
    })
    if (!input) throw new Error('The fixture has no bytes')
    const inspection = await inspect(input, { name: 'depth.nc' })
    expect(inspection).toMatchObject({
      status: 'open',
      datasetCount: 1,
      datasets: [{ width: 3, height: 2, sampleType: 'int16' }],
      next: ['preview', 'INPUT', '--output', 'preview.png'],
      message: 'The file gives no regular map grid, so its arrays are read by pixel index.',
    })
    const { npy } = await extract(input, { name: 'depth.nc' })
    const view = new DataView(npy.buffer, npy.byteOffset + npy.length - 12, 12)
    expect(Array.from({ length: 6 }, (_, i) => view.getInt16(i * 2, true))).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
    expect((await preview(input, { name: 'depth.nc' })).width).toBe(3)
  })

  it('names each array, and takes the only map when nobody chooses', async () => {
    const degrees = (values: string) => [{ name: 'units', type: 'char', values } as const]
    const { bytes } = createNetCdfClassicFixture({
      version: 1,
      dimensions: [
        { name: 'lat', length: 2 },
        { name: 'lon', length: 3 },
      ],
      variables: [
        { name: 'cov\u202e\n1', dimensions: ['lat', 'lat'], type: 'byte', values: [1, 2, 3, 4] },
        {
          name: 'lat',
          dimensions: ['lat'],
          type: 'float',
          attributes: degrees('degrees_north'),
          values: [50, 49],
        },
        {
          name: 'lon',
          dimensions: ['lon'],
          type: 'float',
          attributes: degrees('degrees_east'),
          values: [7, 8, 9],
        },
        { name: 'depth', dimensions: ['lat', 'lon'], type: 'byte', values: [5, 6, 7, 8, 9, 10] },
      ],
    })
    if (!bytes) throw new Error('The fixture has no bytes')
    const { datasets, message } = await inspect(bytes, { name: 'depth.nc' })
    expect(datasets.map(({ name, width, axes }) => [name, width, axes.length])).toEqual([
      ['depth', 3, 2],
      // Marks that would change the text around the name are gone.
      ['cov 1', undefined, 2],
    ])
    expect(message).toBe(
      'This file has 2 datasets. "dataset" 0 is the main picture and the default.',
    )
    expect([...(await openImage(bytes).pixels()).data]).toEqual([5, 6, 7, 8, 9, 10])
    expect([...(await openImage({ file: bytes, dataset: 1 }).pixels()).data]).toEqual([1, 2, 3, 4])
  })

  it('says that palette samples are indexes', async () => {
    const input = rmfBytes(4, 4, 1, [Uint8Array.of(0x32, 0x10)])
    const { status, message } = await inspect(input, { name: 'map.rsw' })
    expect(status).toBe('open')
    expect(message).toContain('The samples are palette indexes, not brightness.')
  })
})
