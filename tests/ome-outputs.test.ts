import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCommand } from '../src/blocks/cli/run.ts'
import { openImage, run, zarrStore } from '../src/blocks/node.ts'
import { convertCommand } from '../src/convert/cli.ts'
import { type ConvertRecipe, convert, explainConvert, folderSink } from '../src/convert/node.ts'
import { inspect } from '../src/inspect/node.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { WrittenAxis, WrittenImage } from '../src/programs/writer.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { mapEntries } from '../src/writers/entries.ts'
import { createEntryWriter, createSampleWriter, writeTiles } from '../src/writers/index.ts'
import { allocate } from '../src/writers/tiles.ts'
import { npyFile } from './helpers/engine-job.ts'

const width = 40
const height = 34
const place = { space: 'µm', x: 0, y: 0, stepX: 0.25, stepY: 0.5 }
const axes: readonly WrittenAxis[] = [
  { name: 't', length: 2, step: 3, start: 0, unit: 's' },
  { name: 'c', length: 2, labels: ['DAPI', 'GFP'] },
  { name: 'z', length: 3, step: 1.5, start: 0, unit: 'µm' },
]
/** Another value for every sample of the stack. */
const value = (t: number, c: number, z: number, x: number, y: number) =>
  2000 * (t * 6 + c * 3 + z) + y * width + x

/** A stack as an OME-TIFF. */
async function stack(shape: Partial<WrittenImage> = {}) {
  const image = {
    ...{ width, height, channels: 1, type: 'uint16', kind: 'values', place, axes },
    ...shape,
  } as const satisfies WrittenImage
  const sink = new Uint8ArraySink()
  const writer = await createSampleWriter('ome-tiff', sink, image, { runtime: nodeRuntime })
  await writeTiles(writer, image, (area, plane) => {
    const data = allocate(image.type, area.width * area.height)
    for (let i = 0; i < data.length; i++)
      data[i] = plane * 2000 + Math.floor(i / area.width) * width + (i % area.width)
    return { ...area, channels: 1, stride: area.width, data }
  })
  await sink.close()
  return sink.toUint8Array()
}

const named = { 'ome-tiff': 'out.ome.tif', 'ome-zarr': 'out.ozx' } as const
type Stack = keyof typeof named
/** One plane of an output, read with the readers of this library. */
const plane = (bytes: Uint8Array, format: Stack, at: Record<string, number>) =>
  openImage(bytes, { name: named[format], at }).pixels()
const axesOf = async (bytes: Uint8Array, format: Stack) =>
  (await inspect(bytes, { name: named[format] })).datasets?.[0]?.axes ?? []

let source: Uint8Array
beforeAll(async () => {
  source = await stack()
})

describe('stacks as OME files', () => {
  it.each(['ome-tiff', 'ome-zarr'] as const)(
    'keeps planes, names and sizes in %s',
    async (format) => {
      const { bytes, changes, report, recipe, program } = await convert(source, { format })
      expect(changes).toEqual([])
      expect(report).toContain('40 x 34 pixels, 12 planes')
      const plan = await explainConvert(source, { format })
      expect(plan.report).toContain('40 x 34 pixels, 12 planes')
      expect(plan.memory.outputPixelBytes).toBe(12 * 40 * 34 * 2)
      const found = await axesOf(bytes, format)
      const by = (id: string) => found.find((axis) => axis.id.toLowerCase().startsWith(id))
      expect(by('x')).toMatchObject({ length: 40, coordinates: { step: 0.25 } })
      expect(by('y')).toMatchObject({ length: 34, coordinates: { step: 0.5 } })
      expect(by('z')).toMatchObject({ length: 3, coordinates: { step: 1.5 } })
      expect(by('t')).toMatchObject({ length: 2, coordinates: { step: 3 } })
      const [t = '', c = '', z = ''] = ['t', 'c', 'z'].map((id) => by(id)?.id)
      const { data, sampleType } = await plane(bytes, format, { [t]: 1, [c]: 0, [z]: 2 })
      expect([sampleType, data[0], data[41]]).toEqual([
        'uint16',
        value(1, 0, 2, 0, 0),
        value(1, 0, 2, 1, 1),
      ])
      // Both the recipe and the program give the same file again.
      expect(recipe).toEqual({ version: 1, format, at: { time: 'all', channel: 'all', z: 'all' } })
      if (!program) throw Error('Missing program')
      const [again] = Object.values(await run(source, program).results())
      for (const same of [again, await convert(source, recipe)])
        expect(Buffer.compare(same?.bytes ?? new Uint8Array(), bytes)).toBe(0)
    },
  )

  it('applies the size, the region and every step to each plane', async () => {
    const region = { x: 8, y: 4, width: 20, height: 12 }
    const { bytes, width, program } = await convert(source, {
      format: 'ome-tiff',
      region,
      width: 10,
    })
    expect(width).toBe(10)
    const { data } = await plane(bytes, 'ome-tiff', { time: 1, channel: 1, z: 1 })
    // The mean of two by two pixels.
    expect(data[0]).toBe(value(1, 1, 1, 8, 4) + (0 + 1 + 40 + 41) / 4)
    expect(program?.open).toMatchObject({ region })

    const open = { at: { time: 0, channel: 1, z: 'all' } } as const
    const program2 = openImage(source, open).blur({ sigma: 1 }).calculate({ formula: 'image * 2' })
    const made = await program2.file({ format: 'ome-zarr' })
    const one = openImage(source, { at: { ...open.at, z: 2 } })
    const wanted = await one.blur({ sigma: 1 }).calculate({ formula: 'image * 2' }).pixels()
    const got = await plane(made.bytes, 'ome-zarr', { z: 2 })
    expect(Buffer.compare(Buffer.from(got.data.buffer), Buffer.from(wanted.data.buffer))).toBe(0)
  })
})

describe('stacks that need a choice or lose something', () => {
  it('names the axes that OME files do not have, and asks for the rest', async () => {
    const file = npyFile(
      [2, 3, 4, 5],
      new Uint16Array(120).map((_, i) => i),
    )
    const { changes, bytes } = await convert(file, { format: 'ome-tiff' })
    expect(changes.map(({ message }) => message)).toEqual([
      expect.stringContaining('"axis1" is stored as time (t)'),
      expect.stringContaining('"axis0" is stored as depth (z)'),
    ])
    const { data } = await plane(bytes, 'ome-tiff', { time: 2, z: 1 })
    expect(data[0]).toBe(1 * 60 + 2 * 20)
    const five = npyFile([2, 2, 2, 2, 3, 4], new Uint8Array(192))
    await expect(convert(five, { format: 'ome-zarr' })).rejects.toMatchObject({
      code: 'CHOOSE_PLANE',
      suggested: { at: { axis0: 1 } },
    })
  })

  it('writes the positions of one axis as colors when the recipe says so', async () => {
    const file = npyFile(
      [2, 4, 5, 3],
      new Uint8Array(120).map((_, i) => i),
    )
    const recipe = { format: 'ome-tiff', at: { axis0: 1, axis3: 'all' }, kind: 'color' } as const
    const { bytes, changes } = await convert(file, recipe)
    expect(changes.map(({ code }) => code)).toEqual(['PLANES_DROPPED'])
    const { data, components } = await plane(bytes, 'ome-tiff', {})
    expect([components.length, ...data.slice(0, 4)]).toEqual([3, 60, 61, 62, 63])
    // One axis holds the colors, so the other one needs a position.
    const { axis0: _axis0, ...at } = recipe.at
    await expect(convert(file, { ...recipe, at })).rejects.toMatchObject({ code: 'CHOOSE_PLANE' })
    const both = openImage(file, { at: { axis0: 'all', axis3: 'all' }, kind: 'color' })
    await expect(both.pixels()).rejects.toThrow('Set only one of axis0 and axis3 to "all"')
    await expect(convert(file, { format: 'png', at: { axis0: 'all' } })).rejects.toThrow('"kind"')
  })

  it('says that planes were left out, and refuses a value for each plane', async () => {
    const one = openImage(source, { at: { time: 0, channel: 0 } })
    const { changes } = await one.file({ format: 'ome-tiff' })
    expect(changes).toMatchObject([{ code: 'PLANES_DROPPED' }])
    const all = openImage(source, { at: { time: 0, channel: 0, z: 'all' } })
    await expect(all.threshold({ above: 'otsu' }).file({ format: 'ome-zarr' })).rejects.toThrow(
      'Every plane would get its own',
    )
    await expect(all.file({ format: 'tiff' })).rejects.toThrow('"z"')
  })

  it('keeps uneven times in OME-TIFF, and says that OME-Zarr has no field for them', async () => {
    const positions = [0, 1, 5]
    const uneven = await stack({
      axes: [
        { name: 't', length: 3, positions, unit: 's' },
        { name: 'z', length: 2, start: 4, step: -2, unit: 'µm' },
      ],
    })
    const read = await axesOf(uneven, 'ome-tiff')
    expect(read.find((axis) => axis.id === 'time')?.coordinates).toEqual({
      type: 'lookup',
      first: 0,
      last: 5,
    })
    expect(read.find((axis) => axis.id === 'z')).toMatchObject({
      unit: 'µm',
      coordinates: { type: 'lookup', first: 4, last: 2 },
    })
    const kept = await convert(uneven, { format: 'ome-tiff' })
    expect(kept.changes).toEqual([])
    const text = new TextDecoder('latin1').decode(kept.bytes)
    expect(text).toContain('TheZ="1" TheC="0" TheT="2" DeltaT="5" DeltaTUnit="s" PositionZ="2"')
    const { changes, bytes } = await convert(uneven, { format: 'ome-zarr' })
    // A unit would say that the planes are one second apart.
    const time = (await axesOf(bytes, 'ome-zarr')).find(({ id }) => id === 't')
    expect([time?.length, time?.unit]).toEqual([3, undefined])
    expect(changes).toMatchObject([
      { code: 'UNITS_DROPPED', message: expect.stringContaining('not evenly spaced') },
      { code: 'POSITION_DROPPED', message: expect.stringContaining('go down') },
    ])
  })
})

describe('numbers that stand for values', () => {
  const packed = 'tests/fixtures/values/packed.nc'
  const rule = { scale_factor: 0.005, add_offset: 290, units: 'K' }

  it('writes values with their unit, or the stored numbers with their rule', async () => {
    const zarrOf = async (stored: boolean) => {
      const files = new Map<string, Uint8Array>()
      const { changes } = await convert(
        packed,
        { format: 'ome-zarr', stored },
        { sink: mapEntries(files) },
      )
      expect(changes.map(({ code }) => code)).not.toContain('UNITS_DROPPED')
      const view = await openImage(packed, { stored }).view()
      const store = await zarrStore(view).get('0/zarr.json')
      await view.close()
      return [files.get('0/zarr.json'), store].map((bytes) => {
        const { data_type, attributes } = JSON.parse(new TextDecoder().decode(bytes))
        return { data_type, attributes }
      })
    }
    const values = { data_type: 'float32', attributes: { units: 'K' } }
    expect(await zarrOf(false)).toEqual([values, values])
    const numbers = { data_type: 'int16', attributes: { ...rule, _FillValue: -32768 } }
    expect(await zarrOf(true)).toEqual([numbers, numbers])

    const tiffOf = async (stored: boolean) => {
      const { bytes } = await convert(packed, { format: 'ome-tiff', stored })
      const { data } = await plane(bytes, 'ome-tiff', {})
      return [new TextDecoder('latin1').decode(bytes), data[8]] as const
    }
    const [text, first] = await tiffOf(false)
    expect(text).toContain('role="unittype">K<')
    expect(text).not.toContain('role="scale"')
    expect(first).toBeCloseTo(290 + 0.005 * -544, 4)
    const [stored, number] = await tiffOf(true)
    expect(stored).toContain('role="scale">0.005<')
    expect(number).toBeCloseTo(290 + 0.005 * -544, 4)
  })

  it('says when the channels have rules that one array cannot hold', async () => {
    const image = { width, height, channels: 2, type: 'int16', kind: 'values', place } as const
    const conversions = [
      { scale: 0.5, offset: 1, unit: 'K' },
      { scale: 2, offset: 0 },
    ]
    const made = await createEntryWriter(
      'ome-zarr',
      mapEntries(),
      { ...image, conversions },
      { runtime: nodeRuntime },
    )
    expect(made.changes.map(({ message }) => message)).toContainEqual(
      expect.stringContaining('channel 0 is 0.5 times the number plus 1 K'),
    )
  })
})

describe('places for large outputs', () => {
  let folder = ''
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-ome-'))
    await writeFile(join(folder, 'in.ome.tif'), source)
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))
  const command = (...args: string[]) => convertCommand(args, new AbortController().signal)

  it('writes the same OME-Zarr as a folder and as a ZIP', async () => {
    const target = join(folder, 'a.ome.zarr')
    const recipe: ConvertRecipe = { format: 'ome-zarr' }
    const made = await convert(source, recipe, { sink: folderSink(target) })
    expect(made).toMatchObject({ mimeType: 'application/vnd.zarr', changes: [] })
    const zip = await convert(source, recipe)
    expect(zip.mimeType).toBe('application/zip')
    const at = { t: 1, c: 1, z: 2 }
    const { data } = await openImage(target, { at }).pixels()
    expect(data).toEqual((await plane(zip.bytes, 'ome-zarr', at)).data)
    await expect(convert(source, recipe, { sink: folderSink(target) })).rejects.toThrow('exists')
    await expect(
      convert(source, { format: 'ome-tiff' }, { sink: folderSink(join(folder, 'b')) }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('keeps a folder only when expect passes', async () => {
    const image = openImage(source, { at: { time: 0, channel: 0, z: 0 } }).threshold({ above: 1 })
    const write = (name: string, max: number) =>
      image
        .expect({ marked: { max } })
        .file({ format: 'ome-zarr', sink: folderSink(join(folder, name)) })
    await expect(write('refused.zarr', 0)).rejects.toMatchObject({ code: 'EXPECT_FAILED' })
    await write('kept.zarr', 100)
    const found = ['refused.zarr', 'kept.zarr'].map((name) => existsSync(join(folder, name)))
    expect(found).toEqual([false, true])
  })

  it('removes an unfinished folder when the work stops', async () => {
    const target = join(folder, 'stopped.zarr')
    const controller = new AbortController()
    const sink = folderSink(target)
    let puts = 0
    const stopping = {
      ...sink,
      put: async (name: string, bytes: Uint8Array) => {
        await sink.put(name, bytes)
        if (++puts === 5) controller.abort()
      },
    }
    await expect(
      convert(source, { format: 'ome-zarr' }, { sink: stopping, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect([puts >= 5, existsSync(target)]).toEqual([true, false])
  })

  it('takes the format from the name in the command, and replaces nothing', async () => {
    const input = join(folder, 'in.ome.tif')
    for (const [name, format] of [
      ['c.ome.tif', 'ome-tiff'],
      ['c.ome.zarr', 'ome-zarr'],
      ['c.zarr.zip', 'ome-zarr'],
      ['c.ozx', 'ome-zarr'],
    ] as const) {
      const facts = await command(input, join(folder, name))
      expect(facts).toMatchObject({ recipe: { format }, changes: [] })
      await expect(command(input, join(folder, name))).rejects.toThrow('exist')
    }
    expect((await readFile(join(folder, 'c.ozx'))).subarray(0, 2).toString()).toBe('PK')
    const plain = await command(
      input,
      join(folder, 'd.tif'),
      ...['--at', 'z=1', '--at', 'time=0', '--at', 'channel=0'],
    )
    expect(plain).toMatchObject({ recipe: { format: 'tiff' } })
    await expect(command(input, join(folder, 'e.png'), '--format', 'ome-zarr')).rejects.toThrow(
      'its name ends in .png',
    )
    const program = join(folder, 'program.json')
    const all = { time: 0, channel: 1, z: 'all' }
    await writeFile(program, JSON.stringify({ version: 1, open: { at: all }, steps: [] }))
    const signal = new AbortController().signal
    const give = (name: string) =>
      runCommand([program, input, '--out', `picture=${join(folder, name)}`], signal)
    for (const name of ['g.ome.tif', 'g.zarr.zip']) {
      expect(await give(name)).toMatchObject({ report: expect.stringContaining('3 planes') })
      const { data } = await openImage(join(folder, name), { at: { z: 2 } }).pixels()
      expect(data[0]).toBe(value(0, 1, 2, 0, 0))
    }
    await expect(give('e.zarr')).rejects.toThrow('in .zarr.zip')
    expect((await readdir(folder)).filter((name) => /^[.]|^e/u.test(name))).toEqual([])
  })
})
