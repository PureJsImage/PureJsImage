import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { type OpenOptions, openImage, run } from '../src/blocks/node.ts'
import { openTiffDocument } from '../src/codecs/tiff.ts'
import { convert } from '../src/convert/node.ts'
import { extract, inspect, preview, readPoint } from '../src/inspect/node.ts'
import { MemorySource } from '../src/source.ts'
import { readNpy } from './support/programs/read-values.ts'

// netCDF4, SciPy and Zarr wrote these files. The .npy files hold what netCDF4 reads from them.
const folder = 'tests/fixtures/values/'
const packed = `${folder}packed.nc`
const conversion = { scale: 0.005, offset: 290, unit: 'K' }
const expected = async (name: string) =>
  readNpy(new Uint8Array(await readFile(`${folder}${name}.npy`)))
const numberAt = (i: number) => {
  const [row, column] = [Math.floor(i / 40), i % 40]
  const hidden = (row === 3 && (column === 4 || column === 5)) || (row === 20 && column === 0)
  return hidden ? -32768 : 40 * row + 7 * column - 600
}
const numbers = Array.from({ length: 1200 }, (_, i) => numberAt(i))

/** The text that GDAL reads scales, offsets and units from. */
async function gdalText(bytes: Uint8Array | undefined) {
  if (!bytes) throw Error('There is no file')
  const [page] = (await openTiffDocument(new MemorySource(bytes))).topLevelDirectories
  const tag = await page?.getTag(42112)
  return tag?.kind === 'ascii' ? String(tag.value) : ''
}

// Imagecodecs encoded the ramp floor(i * maximum / 1023) without loss.
it.each(['10.jxl', '12.jxl', '10.avif', '12.avif'])(
  'measures the stored gray samples in %s',
  async (name) => {
    const maximum = name.startsWith('10') ? 1023 : 4095
    const image = openImage(folder + name)
    const { data, sampleType } = await image.pixels()
    expect(sampleType).toBe('uint16')
    expect(Array.from(data, Number)).toEqual(
      Array.from({ length: 1024 }, (_, i) => Math.floor((i * maximum) / 1023)),
    )
    expect((await image.statistics().table()).row(0)).toMatchObject({
      min: 0,
      max: maximum,
      mean: maximum === 1023 ? 511.5 : 2047.001953125,
    })
  },
)

describe('numbers with a scale and an offset', () => {
  it.each([
    ['packed.nc', 'packed'],
    ['classic.nc', 'classic'],
    ['packed.zarr', 'packed'],
    ['wide.nc', 'wide'],
  ])('gives the values that netCDF4 gives for %s', async (file, name) => {
    const right = await expected(name)
    const made = await openImage(folder + file).pixels()
    expect(made.sampleType).toBe(right.type)
    expect(Array.from(made.data, Number)).toEqual(Array.from(right.data, Number))
    expect(made.components[0]).not.toHaveProperty('conversion')
    const { bytes } = await convert(folder + file, { format: 'npy' })
    expect(Array.from(readNpy(bytes).data, Number)).toEqual(Array.from(right.data, Number))
  })

  it('measures and compares values, and names their unit and rule', async () => {
    const image = openImage(packed)
    const values = (await expected('packed')).data
    const warm = image.threshold({ above: 291 })
    const [table, mask] = await Promise.all([image.statistics().table(), warm.pixels()])
    const known = numbers
      .filter((n) => n !== -32768)
      .map((n) => n * conversion.scale + conversion.offset)
    expect(table.row(0)).toMatchObject({
      invalidCount: 3,
      min: Math.min(...known),
      max: Math.max(...known),
    })
    expect(table.columns.find(({ name }) => name === 'mean')?.unit).toBe('K')
    expect(Array.from(mask.data, Number)).toEqual(
      Array.from(values, (v) => (Number(v) > 291 ? 1 : 0)),
    )
    expect(mask.report).toContain('The file stores numbers. Values = 0.005 x number + 290, in K.')
    const picture = await image.file({ format: 'png' })
    expect(picture.report).toMatch(/Values from 28\d\.\d+ to 29\d\.\d+ K are shown/u)
  })

  it('finds the same Otsu level for values that are 0.005 apart as for whole numbers', async () => {
    const mark = (open: OpenOptions) =>
      openImage(packed, open).threshold({ above: 'otsu' }).pixels()
    const [values, whole] = await Promise.all([mark({}), mark({ stored: true })])
    expect(values.data).toEqual(whole.data)
  })

  it('keeps the numbers with `stored`, also in a saved program and a second image', async () => {
    const image = openImage(packed, { stored: true })
    const made = await image.pixels()
    expect(made.sampleType).toBe('int16')
    expect(Array.from(made.data, Number)).toEqual(numbers)
    expect(made.components[0]).toMatchObject({ conversion })
    expect(made.report).toContain('These are the numbers in the file, because "stored" is set.')

    const saved = image.toJSON()
    expect(saved.open).toEqual({ stored: true })
    const again = await (await run(packed, saved)).pixels()
    expect(again.data).toEqual(made.data)

    const both = await openImage(packed)
      .calculate({
        formula: 'image - 0.005 * numbers',
        with: { numbers: { open: { file: 'source', stored: true } } },
      })
      .statistics()
      .table()
    expect(both.row(0).min).toBeCloseTo(290, 3)
    expect(both.row(0).max).toBeCloseTo(290, 3)
    // @ts-expect-error It is on or off.
    expect(() => openImage(packed, { stored: 'yes' })).toThrow('stored')
  })

  it('keeps the numbers of a mask and of labels', async () => {
    for (const kind of ['labels', 'mask'] as const) {
      const { sampleType, report } = await openImage(packed, { kind }).pixels()
      expect(sampleType).toBe('int16')
      expect(report).not.toContain('The file stores numbers')
    }
  })

  it.each(['tiff', 'cog'] as const)(
    'writes %s with the unit, or numbers with the rule',
    async (format) => {
      const [values, whole] = await Promise.all([
        convert(packed, { format }),
        convert(packed, { format, stored: true }),
      ])
      const unit = '<Item name="UNITTYPE" sample="0" role="unittype">K</Item>'
      const text = await gdalText(values.bytes)
      expect(text).toContain(unit)
      expect(text).not.toContain('SCALE')
      expect((await gdalText(whole.bytes)).split('\n')).toEqual(
        expect.arrayContaining([
          '  <Item name="OFFSET" sample="0" role="offset">290</Item>',
          '  <Item name="SCALE" sample="0" role="scale">0.005</Item>',
          `  ${unit}`,
        ]),
      )
      if (!whole.bytes) throw Error('Missing TIFF')
      expect((await inspect(whole.bytes)).datasets?.[0]?.components?.[0]).toMatchObject({
        conversion,
      })
      expect(whole.recipe.stored).toBe(true)
      for (const { bytes, program } of [values, whole]) {
        if (!program) throw Error('There is no program')
        const { picture } = await (await run(packed, program)).results()
        expect(picture).toMatchObject({ bytes })
      }
    },
  )

  it.each(['ome-tiff', 'ome-zarr'] as const)(
    'reads the scale, unit and missing values we write in %s',
    async (format) => {
      const { bytes } = await convert(packed, { format, stored: true })
      if (!bytes) throw Error('Missing output')
      const input = openImage(bytes, { name: format === 'ome-zarr' ? 'out.ozx' : 'out.ome.tif' })
      const { data, components } = await input.pixels()
      expect(components[0]?.unit).toBe('K')
      expect(Array.from(data, Number)).toEqual(Array.from((await expected('packed')).data, Number))
      expect((await input.statistics().table()).row(0).invalidCount).toBe(3)
    },
  )

  it('shows values in a tile of a view', async () => {
    const view = await openImage(packed).view({ tileSize: 64 })
    try {
      const right = (await expected('packed')).data
      const { data } = (await view.tile({ level: 0, x: 0, y: 0 })).pixels()
      expect(Array.from(data, Number)).toEqual(Array.from(right, Number))
    } finally {
      await view.close()
    }
  })

  it('states the rule beside the stored numbers that it reads directly', async () => {
    const select = { dataset: 0 }
    const [point, hidden, file, shown, picture] = await Promise.all([
      readPoint(packed, { ...select, x: 7, y: 9 }),
      readPoint(packed, { ...select, x: 4, y: 3 }),
      extract(packed, select),
      inspect(packed, select),
      preview(packed, select),
    ])
    expect(point).toMatchObject({ value: -191, valid: true, conversion })
    expect(point.described).toBeCloseTo(289.045, 9)
    expect(hidden).toMatchObject({ value: -32768, valid: false, conversion })
    expect(hidden).not.toHaveProperty('described')
    expect(file).toMatchObject({ sampleType: 'int16', conversion })
    expect(shown.datasets[0]?.components?.[0]).toMatchObject({ conversion })
    // The picture is described in kelvin.
    const { display } = picture
    if (display?.method !== 'percentile') throw new Error('Expected a percentile display')
    expect(display.unit).toBe('K')
    expect(display.min).toBeCloseTo(287.305, 9)
    expect(display.max).toBeCloseTo(293.86, 9)
  })
})

it('keeps signed JP2 values through wavelet reduction, a crop and a preview', async () => {
  const file = `${folder}signed.jp2`
  // Imagecodecs wrote 3*i - 1536 at 12 bits. OpenJPEG decoded the lowest level.
  const region = { x: 20, y: 24, width: 12, height: 8 }
  const part = await openImage(file, { level: 2, region }).pixels()
  expect(part.sampleType).toBe('int16')
  expect(Array.from(part.data, Number)).toEqual([828, 840, 854, 1266, 1278, 1292])
  expect((await preview(file)).display).toMatchObject({
    method: 'percentile',
    min: -1506,
    max: 1503,
  })
})

it('measures one packed sample in float64 before comparing it to a limit', async () => {
  const part = openImage(`${folder}classic.nc`).region({ x: 23, y: 11, width: 1, height: 1 })
  const result = await part.statistics().table()
  expect(result.row(0)).toMatchObject({ mean: 290.005, min: 290.005, max: 290.005 })
  expect((await part.threshold({ above: 290.005001 }).pixels()).data[0]).toBe(0)
})

it('calculates with the same packed value as a point', async () => {
  const part = openImage(`${folder}classic.nc`).region({ x: 23, y: 11, width: 1, height: 1 })
  const difference = await part.calculate({ formula: 'image - 290.005' }).pixels()
  expect(difference.data[0]).toBe(0)
})

it('compares the same packed value with its unpacked equivalent', async () => {
  const measured = await openImage(packed)
    .compare({
      with: {
        open: { file: 'source', stored: true },
        steps: [{ calculate: { formula: 'image * 0.005 + 290' } }],
      },
    })
    .table()
  expect(measured.row(0).largest).toBe(0)
})

it('averages the same packed values when shrinking a region', async () => {
  const part = openImage(packed).region({ x: 23, y: 11, width: 2, height: 1 })
  const smaller = await part.resize({ width: 1 }).pixels()
  expect(smaller.data[0]).toBe((290.005 + 290.04) / 2)
})

it('keeps a packed value through a mask and rounds it only for output', async () => {
  const part = openImage(`${folder}classic.nc`).region({ x: 23, y: 11, width: 1, height: 1 })
  const masked = part.mask({ with: part.threshold({ above: 1 }) })
  const mark = masked.threshold({ above: 290.005001 })
  expect((await mark.pixels()).data[0]).toBe(0)
  expect((await masked.statistics().table()).row(0).mean).toBe(290.005)
  expect((await masked.calculate({ formula: 'image - 290.005' }).pixels()).data[0]).toBe(0)
  expect((await masked.compare({ with: part }).table()).row(0).largest).toBe(0)
  const objects = masked.threshold({ above: 1 }).objects({ measure: masked })
  expect((await objects.table()).row(0).mean).toBe(290.005)
  const rounded = Float32Array.of(290.005)
  expect((await masked.pixels()).data).toEqual(rounded)
  const saved = await masked.file({ format: 'npy' })
  expect((await openImage(saved.bytes).pixels()).data).toEqual(rounded)
})

it('keeps compact filter outputs without rounding the input of the next step', async () => {
  const part = openImage(packed).region({ x: 23, y: 11, width: 2, height: 1 })
  const masked = part.mask({ with: part.threshold({ above: 1 }) })
  const smaller = masked.resize({ width: 1 })
  const mean = (290.005 + 290.04) / 2
  expect((await smaller.pixels()).data).toEqual(Float32Array.of(mean))
  expect((await smaller.statistics().table()).row(0).mean).toBe(mean)
  expect((await masked.blur({ sigma: 1 }).pixels()).sampleType).toBe('float32')
  expect((await masked.median({ radius: 1 }).pixels()).sampleType).toBe('float32')
  expect((await part.sharpen({}).pixels()).sampleType).toBe('float32')
  expect((await part.resize({ width: 1 }).pixels()).sampleType).toBe('float64')
})
