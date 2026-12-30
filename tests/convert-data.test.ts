import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import sharp from 'sharp'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { defineBlock, openImage, run } from '../src/blocks/node.ts'
import type { SourceOptions } from '../src/blocks/source.ts'
import {
  type ConvertRecipe,
  type ConvertResult,
  convert,
  convertMany,
  explainConvert,
} from '../src/convert/node.ts'
import { inspect } from '../src/inspect/node.ts'
import type { OutputOptions, Program } from '../src/programs/types.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { answerOf, npyFile, npyPlane } from './helpers/engine-job.ts'
import { createNetCdfClassicFixture } from './helpers/netcdf-classic-fixture.ts'
import { tiledGeoTiff } from './helpers/stac-cog.ts'
import { fits } from './support/programs/files.ts'
import { readNpy, readTiff } from './support/programs/read-values.ts'

const wide = 700
const high = 520
/** A slope, so the average of a square is the value at its middle. */
const slope = (x: number, y: number) => 1000 + 20 * x + 30 * y
const map = tiledGeoTiff({
  width: wide,
  height: high,
  tile: 256,
  bits: 16,
  transform: [10, 0, 500_000, 0, -10, 4_600_000],
  epsg: 32631,
  sample: slope,
})
const containers = 'tests/fixtures/scientific-containers'
const codes = ({ changes }: Pick<ConvertResult, 'changes'>) => changes.map(({ code }) => code)
const same = (a: Uint8Array | undefined, b: Uint8Array) => a && Buffer.compare(a, b) === 0

/** Run a saved program without `convert`. */
async function runSaved(data: Uint8Array, saved: Program) {
  const program: Program = JSON.parse(JSON.stringify(saved))
  const [output] = Object.values(program.outputs ?? {})
  if (!output || 'from' in output) throw new Error('The program writes no image')
  const want = { kind: 'file', ...(output as OutputOptions) } as const
  const { value } = await answerOf(data, program.steps, want, program.open as SourceOptions)
  return 'bytes' in value ? value.bytes : undefined
}

/** Latitudes that grow with the row. The rows hold 0, 100 and 200. */
function southFirst() {
  const units = (values: string) => [{ name: 'units', type: 'char' as const, values }]
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'lat', length: 3 },
      { name: 'lon', length: 2 },
    ],
    variables: [
      {
        name: 'lat',
        dimensions: ['lat'],
        type: 'float',
        attributes: units('degrees_north'),
        values: [50, 51, 52],
      },
      {
        name: 'lon',
        dimensions: ['lon'],
        type: 'float',
        attributes: units('degrees_east'),
        values: [10, 11],
      },
      {
        name: 'height',
        attributes: units('K'),
        dimensions: ['lat', 'lon'],
        type: 'short',
        values: [0, 0, 100, 100, 200, 200],
      },
    ],
  })
  if (!bytes) throw new Error('Expected a small file')
  return bytes
}

describe('convert for measured values', () => {
  let cog: Uint8Array = new Uint8Array()
  beforeAll(async () => {
    cog = (await convert(map, { format: 'cog' })).bytes
  })

  it('uses full-resolution coordinates, area and filter sizes on a stored level', async () => {
    const region = { x: 100, y: 80, width: 120, height: 90 }
    const level = openImage(cog, { level: 1, region })
    const selected = await level.pixels()
    expect([selected.width, selected.height]).toEqual([60, 45])
    expect((await openImage(cog, { level: 1 }).region(region).pixels()).data).toEqual(selected.data)
    if (!(selected.data instanceof Uint16Array)) throw Error('Expected a uint16 level')
    const local = openImage(npyFile(60, selected.data))
    const a = await level.blur({ sigma: 2 }).pixels()
    const b = await local.blur({ sigma: 1 }).pixels()
    expect(a.data).toEqual(b.data)
    const marked = level.threshold({ above: 0 })
    expect((await marked.objects().table()).row(0)).toMatchObject({ ...region, area: 10800 })
    const outline = await marked.outline({ width: 4 }).pixels()
    const color = (x: number) => [...outline.data.slice((60 * 20 + x) * 3, (60 * 20 + x) * 3 + 3)]
    expect(color(1)).toEqual([0, 255, 0])
    expect(color(2)).not.toEqual([0, 255, 0])
  })

  it('distinguishes a missing mask pixel from background after threshold', async () => {
    const data = npyFile(3, Float32Array.of(1, NaN, 0, 1, NaN, 0))
    const mask = openImage(data, { kind: 'mask' })
    const source = openImage(data)
    const grow = { operation: 'dilate', radius: 1 } as const
    expect((await mask.morphology(grow).pixels()).data[1]).toBe(0)
    expect((await source.threshold({ above: 0 }).morphology(grow).pixels()).data[1]).toBe(1)
    expect((await source.calculate({ formula: 'image + 1' }).pixels()).data[1]).toBeNaN()
    expect((await source.mask({ with: mask }).pixels()).data[1]).toBeNaN()
    expect((await mask.mask({ with: mask }).pixels()).data[1]).toBe(0)
  })

  it('writes the same CSV as the table output', async () => {
    const chain = openImage(southFirst()).statistics()
    const table = await chain.table()
    const { rows } = await chain.results({ rows: { format: 'csv' } })
    expect(table.toCSV()).toBe(new TextDecoder().decode(rows?.bytes))
  })

  it('uses the parameter name to ask for a missing file', async () => {
    const chain = openImage(southFirst()).compare({ with: openImage(southFirst()) })
    const program = chain.toJSON()
    await expect(run(southFirst(), program).table()).rejects.toThrow(
      /^(?!.*complete).*input named "with"/u,
    )
    expect(
      (await run(southFirst(), program, { inputs: { with: southFirst() } }).table()).rowCount,
    ).toBe(1)
  })

  it.each(['tiff', 'cog', 'ome-tiff', 'ome-zarr', 'npy', 'png'] as const)(
    'marks or reports missing samples after resizing to %s',
    async (format) => {
      const input = npyFile(4, Float32Array.of(NaN, NaN, 4, 4, NaN, NaN, 6, 6))
      const made = await convert(input, {
        format,
        width: 2,
        ...(format === 'png' ? { range: [0, 10] as const } : {}),
      })
      if (format === 'png') {
        expect(codes(made)).toContain('MISSING_SAMPLES')
        expect(codes(made)).not.toContain('UNITS_DROPPED')
      } else if (format === 'ome-zarr') {
        const pixels = await openImage(made.bytes, { name: 'values.ozx' }).pixels()
        expect(Array.from(pixels.data, Number)).toEqual([NaN, 5])
        expect(codes(made)).not.toContain('METADATA_DROPPED')
      } else if (format === 'npy') {
        expect(Array.from(readNpy(made.bytes).data)).toEqual([NaN, 5])
      } else {
        const bytes = Buffer.from(made.bytes)
        const directory = bytes.readUInt32LE(4)
        const tags = Array.from(
          { length: bytes.readUInt16LE(directory) },
          (_, i) => directory + 2 + i * 12,
        )
        const tag = tags.find((at) => bytes.readUInt16LE(at) === 42113)
        if (!tag) throw Error('Missing GDAL_NODATA')
        expect(bytes.toString('ascii', tag + 8, tag + 11)).toBe('nan')
      }
    },
  )

  it('averages the smallest stored copy that is large enough', async () => {
    const small = await convert(cog, { format: 'npy', width: 100 })
    expect(small).toMatchObject({ width: 100, height: 74, exact: false, kind: 'values' })
    expect(small.changes[0]).toEqual({
      code: 'LEVEL_USED',
      message:
        'Made from the smaller copy of 350 x 260 pixels that the file holds, not from all 700 x 520.',
    })
    expect(small.program?.open).toMatchObject({ level: 1 })
    expect(small.recipe).not.toHaveProperty('level')
    const { data } = readNpy(small.bytes)
    const whole = readNpy((await convert(map, { format: 'npy', width: 100 })).bytes)
    for (const i of [0, 99, 3750, 7399]) {
      const [x, y] = [(i % 100) + 0.5, Math.floor(i / 100) + 0.5]
      const middle = slope((x * wide) / 100 - 0.5, (y * high) / 74 - 0.5)
      // One stored sample more or less on a side moves the middle by half a sample.
      expect(Math.abs((data[i] ?? 0) - middle)).toBeLessThan(35)
      expect(Math.abs((whole.data[i] ?? 0) - middle)).toBeLessThan(20)
    }
    // Neither copy has enough pixels for this.
    expect(codes(await convert(cog, { format: 'png', width: 351 }))).not.toContain('LEVEL_USED')
  })

  it('keeps every value and the place on the map in TIFF and COG', async () => {
    for (const format of ['tiff', 'cog'] as const) {
      const { bytes, exact } = await convert(map, { format })
      expect(exact).toBe(true)
      const { data, type } = readTiff(bytes)
      expect(type).toBe('uint16')
      expect(data[519 * wide + 699]).toBe(slope(699, 519))
      expect([...Array(5).keys()].map((i) => data[i * 7919])).toEqual(
        [...Array(5).keys()].map((i) => slope((i * 7919) % wide, Math.floor((i * 7919) / wide))),
      )
      const region = { x: 100, y: 50, width: 280, height: 140 }
      const part = await convert(map, { format, region, width: 40 })
      const text = JSON.stringify(await inspect(part.bytes))
      // The corner moves by the region, and a pixel covers seven of the file.
      for (const value of [501_000, 4_599_500, 70]) expect(text).toContain(String(value))
    }
  })

  it('gives the same bytes from its recipe and from its program', async () => {
    const recipes: ConvertRecipe[] = [
      { format: 'png', width: 90, palette: 'viridis' },
      { format: 'webp', width: 80, height: 80, fit: 'contain', background: '#ff8000' },
      { format: 'jpeg', width: 60, height: 60, fit: 'cover', region: at(10, 20, 600, 400) },
      { format: 'tiff', width: 50 },
      { format: 'npy', region: at(3, 5, 20, 10) },
      { accept: ['webp', 'png'], maxPixels: 5000 },
      { format: 'jpeg', width: 120, maxBytes: 1500 },
    ]
    for (const recipe of recipes) {
      const made = await convert(cog, recipe)
      const again: ConvertRecipe = JSON.parse(JSON.stringify(made.recipe))
      const plan = await explainConvert(cog, again)
      expect([plan.width, plan.height]).toEqual([made.width, made.height])
      expect(same((await convert(cog, again)).bytes, made.bytes), JSON.stringify(recipe)).toBe(true)
      if (!made.program) throw Error('Missing program')
      expect(same(await runSaved(cog, made.program), made.bytes), JSON.stringify(recipe)).toBe(true)
    }
  })

  it('names the reader of a gray map in its program, so that the gray stays the same', async () => {
    const gray = tiledGeoTiff({
      width: 32,
      height: 32,
      tile: 32,
      bits: 8,
      transform: [10, 0, 500_000, 0, -10, 4_600_000],
      epsg: 32631,
      sample: (x, y) => 100 + x + y,
    })
    const made = await convert(gray, { format: 'png' })
    expect(await sharp(made.bytes).extractChannel(0).raw().toBuffer()).toMatchObject({ 0: 100 })
    if (!made.program) throw Error('Missing program')
    const { picture } = await run(gray, made.program).results()
    expect(same(picture?.bytes, made.bytes)).toBe(true)
  })

  it.each(['#ffffff', 'transparent'])(
    'measures gray16 without the %s border',
    async (background) => {
      // At 100 samples, the first and last values lie outside the display range.
      const input = await sharp(
        Uint16Array.from({ length: 100 }, (_, i) => 10000 + 300 * i),
        {
          raw: { width: 20, height: 5, channels: 1 },
        },
      )
        .toColourspace('grey16')
        .png()
        .toBuffer()
      const plain = { format: 'png', width: 20 } as const
      const box = { ...plain, height: 9, fit: 'contain', background } as const
      const options = { describe: true }
      const { inside, padded, fixed } = await convertMany(
        input,
        {
          inside: plain,
          padded: box,
          fixed: { ...box, range: [0, 65535] },
        },
        options,
      )
      expect(padded.recipe.range).toEqual([10300, 39400])
      expect(padded.recipe.range).toEqual(inside.recipe.range)
      const display = (out: ConvertResult) => out.changes.find((c) => c.code === 'VALUES_TO_COLORS')
      expect(display(padded)).toEqual(display(inside))
      expect(display(padded)?.message).toContain('2%')
      expect(fixed.recipe.range).toEqual([0, 65535])
      const content = await sharp(padded.bytes)
        .extract({ left: 0, top: 2, width: 20, height: 5 })
        .removeAlpha()
        .raw()
        .toBuffer()
      expect(content).toEqual(await sharp(inside.bytes).raw().toBuffer())
      expect((await convert(input, padded.recipe)).bytes).toEqual(padded.bytes)
      const plan = await explainConvert(input, box, options)
      expect(plan.changes.find((c) => c.code === 'VALUES_TO_COLORS')?.possible).toBe(true)
      if (background === 'transparent') expect(padded.program).toBeUndefined()
      else {
        if (!padded.program) throw Error('Missing program')
        expect((await run(input, padded.program).results()).picture?.bytes).toEqual(padded.bytes)
      }
    },
  )

  it('colors gray16 values before adding the border of a padded picture', async () => {
    const input = await sharp(Uint16Array.of(1, 4096, 60000, 65535), {
      raw: { width: 4, height: 1, channels: 1 },
    })
      .toColourspace('grey16')
      .png()
      .toBuffer()
    const plain = { format: 'png', palette: 'viridis', range: [0, 65535] } as const
    const box = {
      format: 'png',
      width: 4,
      height: 3,
      fit: 'contain',
      background: '#abc123',
    } as const
    const color = { ...plain, ...box }
    const out = await convert(input, color)
    const rgb = (bytes: Uint8Array) => sharp(bytes).removeAlpha().raw().toBuffer()
    const border = Buffer.from('abc123'.repeat(4), 'hex')
    expect(await rgb(out.bytes)).toEqual(
      Buffer.concat([border, await rgb((await convert(input, plain)).bytes), border]),
    )
    if (!out.program) throw Error('Missing program')
    expect(await runSaved(input, out.program)).toEqual(out.bytes)
    const normal = await convert(input, box)
    for (const pair of [
      { color, box },
      { box, color },
    ])
      expect(await convertMany(input, pair)).toEqual({ color: out, box: normal })
  })

  it('plans lost units and flags missing values before reading the samples', async () => {
    const input = readFileSync('tests/fixtures/values/packed.nc')
    for (const format of ['png', 'npy'] as const) {
      const recipe = {
        format,
        width: 14,
        height: 12,
        fit: 'contain',
        background: '#abc123',
      } as const
      const wanted = format === 'png' ? recipe : { format }
      const plan = await explainConvert(input, wanted, { describe: true })
      const result = await convert(input, wanted, { describe: true })
      const units = result.changes.find((c) => c.code === 'UNITS_DROPPED')
      expect(units?.message).toContain('K')
      expect(plan.changes).toContainEqual(units)
      const missing = plan.changes.find((c) => c.code === 'MISSING_SAMPLES')
      if (format === 'png') {
        expect(missing?.possible).toBe(true)
        expect(codes(result)).toContain('MISSING_SAMPLES')
      } else expect(missing).toBeUndefined()
    }
  })

  it('describes how many bits each stored value has', async () => {
    const files = [
      ['tests/fixtures/values/packed.nc', 16],
      ['docs-astro/public/demo-data/scientific/hela/hela-z.gsf', 32],
    ] as const
    for (const [file, bits] of files) {
      const { source } = await convert(file, { format: 'png', width: 20 }, { describe: true })
      expect(source?.bitDepth).toBe(bits)
    }
  })

  it('draws a map north up, and leaves the rows of NPY as they are', async () => {
    const south = southFirst()
    const plan = await explainConvert(south, { format: 'png', range: [0, 250] }, { describe: true })
    expect(codes(plan)).toEqual(
      expect.arrayContaining(['TURNED', 'UNITS_DROPPED', 'POSITION_DROPPED']),
    )
    const picture = await convert(south, { format: 'png', range: [0, 250] })
    const pixels = await sharp(picture.bytes).extractChannel(0).raw().toBuffer()
    expect([...pixels]).toEqual([204, 204, 102, 102, 0, 0])
    expect(codes(picture)).toContain('TURNED')
    expect(codes(picture)).toContain('UNITS_DROPPED')
    const tiff = await convert(south, { format: 'tiff' })
    expect(Array.from(readTiff(tiff.bytes).data)).toEqual([200, 200, 100, 100, 0, 0])
    const array = await convert(south, { format: 'npy' })
    expect(Array.from(readNpy(array.bytes).data)).toEqual([0, 0, 100, 100, 200, 200])
    expect(codes(array).filter((code) => code === 'POSITION_DROPPED')).toHaveLength(1)
    expect(array.report).toContain('The first row is the southern one')
    // A region counts rows as the file stores them.
    const region = { x: 0, y: 0, width: 2, height: 2 }
    const part = await convert(south, { format: 'tiff', region })
    expect(Array.from(readTiff(part.bytes).data)).toEqual([100, 100, 0, 0])
  })

  it('writes a size on the sky as a lost fact and not as a place on a map', async () => {
    const cards = ['SIMPLE  = T', 'BITPIX  = 8', 'NAXIS   = 2', 'NAXIS1  = 8', 'NAXIS2  = 8']
    cards.push("CTYPE1  = 'RA---TAN'", "CTYPE2  = 'DEC--TAN'", 'CRVAL1  = 30', 'CRVAL2  = 40')
    cards.push('CD1_1   = -0.003', 'CD1_2   = 0.004', 'CD2_1   = 0.004', 'CD2_2   = 0.003', 'END')
    const text = cards
      .map((card) => card.padEnd(80))
      .join('')
      .padEnd(2880)
    const sky = new File([text, new Uint8Array(2880)], 'sky.fits')
    const { bytes, changes } = await convert(sky, { format: 'tiff', width: 4 })
    const { datasets } = await inspect(bytes)
    expect(datasets[0]?.noData).toBe('NaN')
    expect(datasets[0]?.spatialReference).toBeUndefined()
    expect(changes.map(({ message }) => message)).toContainEqual(
      expect.stringContaining('The pixel size of 0.01 x 0.01 deg'),
    )
  })

  it('keeps the place of a map that is only written in its axes', async () => {
    const { bytes, changes } = await convert(`${containers}/root-scales.nc`, {
      format: 'tiff',
      dataset: 2,
      at: { axis0: 0 },
    })
    // The numbers that GDAL gives for this file.
    const { datasets } = await inspect(bytes)
    const pixelToWorld = [0.25, 0, 0, 0, -0.25, -89.25]
    expect(datasets[0]?.spatialReference).toMatchObject({ pixelToWorld })
    expect(changes.at(-1)?.message).toBe(
      'The file holds the map position, and only the name of its coordinate system, geographic.',
    )
  })

  it('reads the pixels once for several outputs', async () => {
    const count = async (use: (source: ImageSource) => Promise<unknown>) => {
      const memory = new MemorySource(map)
      let bytes = 0
      await use({
        size: memory.size,
        read(offset, length, options) {
          bytes += length
          return memory.read(offset, length, options)
        },
      })
      return bytes
    }
    const recipes = {
      picture: { format: 'png', width: 90 },
      values: { format: 'tiff', width: 200 },
      array: { format: 'npy' },
    } as const
    const one = await count((source) => convert(source, recipes.array))
    let made: Record<keyof typeof recipes, ConvertResult> | undefined
    const all = await count(async (source) => {
      made = await convertMany(source, recipes)
    })
    expect(all).toBeLessThan(1.1 * one)
    for (const name of ['picture', 'values', 'array'] as const)
      expect(same(made?.[name].bytes, (await convert(map, recipes[name])).bytes)).toBe(true)
  })

  it('keeps the size and the border of each output that shares a resize', async () => {
    const box = { width: 60, height: 90, fit: 'contain' } as const
    const recipes = {
      webp: { format: 'webp', width: 90 },
      jpeg: { format: 'jpeg', width: 90 },
      red: { format: 'png', ...box, background: '#ff0000' },
      blue: { format: 'png', ...box, background: '#0000ff' },
      narrow: { format: 'jpeg', ...box, background: '#0000ff' },
    } as const
    const made = await convertMany(map, recipes)
    for (const name of Object.keys(recipes) as (keyof typeof recipes)[]) {
      const alone = await convert(map, recipes[name])
      expect(made[name]).toEqual(alone)
      expect(made[name].recipe).toMatchObject({ width: recipes[name].width })
      expect(same((await convert(map, made[name].recipe)).bytes, alone.bytes)).toBe(true)
    }
    const { data } = await sharp(made.blue.bytes).removeAlpha().raw().toBuffer({
      resolveWithObject: true,
    })
    expect([...data.subarray(0, 3)]).toEqual([0, 0, 255])
  })

  it('describes the display range of measured values and the encoding of a chain', async () => {
    const values = npyFile(3, Float32Array.of(1, 2, 3, 4, 5, 6))
    const recipe = { format: 'jpeg' } as const
    const plan = await explainConvert(values, recipe, { describe: true })
    expect(plan.changes).toContainEqual(
      expect.objectContaining({ code: 'VALUES_TO_COLORS', possible: true }),
    )
    const chain = (await openImage(values, npyPlane)).threshold({ above: 2 })
    const r = await convert(chain, recipe, { describe: true })
    expect(r.source).toBeUndefined()
    expect(r.changes).toContainEqual(
      expect.objectContaining({ code: 'LOSSY_ENCODING', loss: 'pixels' }),
    )
  })

  it('finishes a chain of blocks, and writes to a sink', async () => {
    const values = Uint8Array.from({ length: 64 * 64 }, (_, i) => (i % 64 < 16 ? 240 : 10))
    const chain = (await openImage(npyFile(64, values), npyPlane)).threshold({ above: 100 })
    const mask = await convert(chain, { format: 'npy', width: 8 })
    expect(
      Array.from(readNpy(mask.bytes).data.length ? readNpy(mask.bytes).data : []).slice(0, 4),
    ).toEqual([1, 1, 0, 0])
    const deep = (await openImage(map)).threshold({ above: 9000 })
    expect(codes(await convert(deep, { format: 'png', width: 40 }))).toEqual(['POSITION_DROPPED'])
    expect(mask.program?.steps).toMatchObject([{ threshold: {} }, { resize: { width: 8 } }])
    await expect(convert(chain, { format: 'npy', region: at(0, 0, 2, 2) })).rejects.toThrow(
      '"region" belongs to the chain',
    )
    const invert = defineBlock({
      name: 'my.invert',
      purpose: 'Turn a mask around.',
      neighbours: 0,
      parameters: {},
      run(input, output, _parameters, { width, height, start, stride }) {
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++)
            output[y * width + x] = 1 - (input[start + y * stride + x] ?? 0)
      },
    })
    const inverted = await convert(chain.use(invert), { format: 'npy', width: 8 })
    expect(Array.from(readNpy(inverted.bytes).data).slice(0, 4)).toEqual([0, 0, 1, 1])
    const sink = new Uint8ArraySink()
    const facts = await convert(chain, { format: 'npy', width: 8 }, { sink })
    expect(facts).not.toHaveProperty('bytes')
    expect(same(sink.toUint8Array(), mask.bytes)).toBe(true)
  })

  it('asks only when a file holds more than one image', async () => {
    // A table of 3 x 4 numbers without names for its axes.
    const { recipe } = await convert(`${containers}/climate.nc`, { format: 'npy' })
    expect(recipe).toMatchObject({ axes: ['axis1', 'axis0'] })
    // The coordinates of the axes are lines of values next to the only image.
    const asked = convert(`${containers}/coordinates.nc`, { format: 'npy' })
    await expect(asked).rejects.toMatchObject({
      code: 'CHOOSE_PLANE',
      suggested: { dataset: 1, axes: ['axis2', 'axis1'], at: { axis0: 1 } },
    })
  })

  it('counts the smallest PNG of a data plane in Base64 characters', async () => {
    const input = npyFile(3, Float32Array.of(1, 2, 3, 4, 5, 6))
    const { bytes } = await convert(input, { format: 'png' })
    await expect(convert(input, { format: 'png', maxBase64Bytes: 5 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: {
        stage: 'encode',
        limit: 'maxBase64Bytes',
        unit: 'bytes',
        allowed: 5,
        smallest: Buffer.from(bytes).toString('base64').length,
        bytesWritten: 0,
      },
    })
  })

  it.each(['png', 'gif'] as const)(
    'saves a %s recipe that runs again after choosing the format',
    async (format) => {
      const recipe = { accept: [format], quality: 70, metadata: 'basic', width: 8 } as const
      const input = npyFile(4, new Uint8Array(16))
      const plan = await explainConvert(input, recipe)
      const result = await convert(input, recipe)
      expect(result.report).not.toContain('quality 70')
      for (const saved of [plan.recipe, result.recipe]) {
        expect(saved.quality).toBeUndefined()
        expect((await convert(input, saved)).bytes).toEqual(result.bytes)
      }
    },
  )

  it('drops the requested quality when a lossless WebP fits the limit', async () => {
    const input = npyFile(24, new Uint8Array(24 * 12))
    const recipe = { accept: ['webp', 'png'], maxBytes: 64, quality: 73 } as const
    const result = await convert(input, recipe, { describe: true, verify: true })
    expect(result.recipe).toMatchObject({ format: 'webp', lossless: true })
    expect(result.recipe.quality).toBeUndefined()
    expect(result.report).not.toContain('quality 73')
    expect((await convert(input, result.recipe)).bytes).toEqual(result.bytes)
    if (!result.program) throw Error('Missing program')
    expect(await runSaved(input, result.program)).toEqual(result.bytes)
  })

  it('stays below a limit, with fewer pixels when no quality fits', async () => {
    const { bytes, width, changes } = await convert(cog, { format: 'png', maxBytes: 600 })
    expect(bytes.length).toBeLessThanOrEqual(600)
    expect(width).toBeLessThan(wide)
    expect(changes).toContainEqual({
      code: 'QUALITY_CHOSEN',
      message: expect.stringMatching(/pixels instead of 700 x 520 to stay within 600 bytes/u),
    })
  })
})

describe('the pixel size in a report', () => {
  /** A Gwyddion field of 4 by 3 heights. */
  const field = (size: string) => {
    const head = `Gwyddion Simple Field 1.0\nXRes = 4\nYRes = 3\nXYUnits = m\n${size}`
    const text = head.padEnd(head.length + 4 - (head.length % 4), '\0')
    return Buffer.concat([Buffer.from(text), Buffer.from(new Float32Array(12).buffer)])
  }
  it('is there only when the file states one', async () => {
    const stated = await convert(field('XReal = 8e-6\nYReal = 6e-6\n'), { format: 'png' })
    expect(stated.report).toContain('The pixel size of 0.000002 x 0.000002 m was left out.')
    const assumed = await convert(field(''), { format: 'png' })
    expect(assumed.report).not.toContain('pixel size')
  })

  it('is never one unit for a pixel that is only counted', async () => {
    // The axes of this FITS file name degrees and no step.
    const file = fits({
      ...{ width: 12, height: 12, channels: 1, type: 'float32' },
      sample: (x, y) => ((x + y) % 5 ? 0 : 9),
    })
    const cards = ["CUNIT1  = 'deg     '", "CUNIT2  = 'deg     '", 'END']
    file.set(Buffer.from(cards.map((card) => card.padEnd(80)).join('')), 400)
    const recipe = { format: 'png', region: at(2, 3, 8, 8), width: 4, height: 4 } as const
    expect((await convert(file, recipe)).report).not.toContain('deg')
    const image = openImage(file, { region: at(2, 3, 8, 8) })
    for (const turned of [image, image.flip({ direction: 'horizontal' })]) {
      const { columns } = await turned.threshold({ above: 1 }).objects().table()
      expect(columns.map(({ name }) => name)).not.toContain('physicalArea')
    }
  })
})

function at(x: number, y: number, width: number, height: number) {
  return { x, y, width, height }
}

describe('a photo', () => {
  it('loads no reader for scientific files', () => {
    const found = new Set<string>()
    const follow = (file: string) => {
      if (found.has(file)) return
      found.add(file)
      const text = readFileSync(file, 'utf8')
      for (const [, type, name = ''] of text.matchAll(
        /^(?:import|export)( type)?[^'"]*?from '(\.[^']+)'/gmu,
      ))
        if (!type) follow(join(dirname(file), name))
    }
    for (const name of ['convert/node', 'convert/photo', 'scientific/formats/flir-fff'])
      follow(`src/${name}.ts`)
    expect(found.size).toBeGreaterThan(20)
    expect([...found].filter((name) => /scientific\/(?:dataset|reader)\.ts$/u.test(name))).toEqual(
      [],
    )
  })
})

it('names what the host lacks for data files and for a memory limit', async () => {
  const inputs = { npy: npyFile(2, new Uint8Array(4)), dcm: new Uint8Array(200) }
  inputs.dcm.set([68, 73, 67, 77], 128)
  const raw = { width: 2, height: 2, channels: 1 } as const
  const png = await sharp(Uint8Array.of(1, 2, 3, 4), { raw })
    .png()
    .toBuffer()
  const exif = { IFD0: { Artist: 'A' } }
  const jpeg = await sharp(png).withExif(exif).jpeg().toBuffer()
  try {
    // An earlier conversion can leave a working decoder in the metadata reader.
    vi.resetModules()
    vi.stubGlobal('TextDecoder', undefined)
    const { convert, explainConvert } = await import('../src/convert/node.ts')
    for (const [name, input] of Object.entries(inputs))
      await expect(convert(input, { format: 'npy' }), name).rejects.toMatchObject({
        details: { missing: 'TextDecoder' },
      })
    // The metadata is left out in any case, so the picture is still good.
    const { changes } = await convert(jpeg, { format: 'png', width: 1 })
    expect(changes).toContainEqual({
      code: 'METADATA_NOT_CHECKED',
      message:
        'Could not check if the file holds EXIF, ICC and XMP without TextDecoder. The output has none.',
    })
    vi.unstubAllGlobals()
    vi.stubGlobal('CompressionStream', undefined)
    await expect(
      convert(png, { format: 'png', width: 1 }, { maxManagedBytes: 8e6 }),
    ).rejects.toMatchObject({ details: { missing: 'CompressionStream' } })
    const plan = await explainConvert(png, { format: 'png', width: 1 }, { maxManagedBytes: 8e6 })
    expect(JSON.stringify(plan)).toContain('Provide CompressionStream.')
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})

it('reads the color profile and the orientation in XMP without TextDecoder', async () => {
  const create = { width: 16, height: 8, channels: 3, background: '#3a7' } as const
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF
    xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""
    xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Make="日本" tiff:Orientation="6"
    /></rdf:RDF></x:xmpmeta>`
  const photo = await sharp({ create }).withIccProfile('p3').withXmp(xmp).avif().toBuffer()
  const recipe = { format: 'png', width: 4 } as const
  const expected = await convert(photo, recipe)
  expect(expected).toMatchObject({ width: 4, height: 8 })
  vi.stubGlobal('TextDecoder', undefined)
  try {
    expect((await convert(photo, recipe)).bytes).toEqual(expected.bytes)
  } finally {
    vi.unstubAllGlobals()
  }
})
