import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { openImage } from '../src/blocks/open-node.ts'
import { convert, convertMany, inspect } from '../src/index.ts'
import type { InspectedLayer } from '../src/inspect/types.ts'
import {
  bytes,
  type MadeLayer,
  type MadePsd,
  makePsd,
  u16,
  u32,
  unicode,
} from './support/make-psd.ts'

const white = (count: number) => new Uint8Array(count).fill(255)

const withLayers = (layers: readonly MadeLayer[], options: Partial<MadePsd> = {}) => {
  const { width = 8, height = 6 } = options
  const planes = [0, 1, 2].map(() => white(width * height))
  return makePsd({ width, height, planes, layers, ...options })
}

const filled = (width: number, height: number, [r, g, b]: readonly number[], alpha?: Uint8Array) =>
  [
    ...(alpha ? [[-1, alpha] as const] : []),
    ...[r, g, b].map((value, id) => [id, new Uint8Array(width * height).fill(value ?? 0)] as const),
  ] as const

// A piece of the settings format: a name, a class, and items with a key, a type and a value.
const key = (name: string) => bytes(u32(name.length), name)
const settings = (...items: readonly Uint8Array[]) =>
  bytes(unicode(''), key('null'), u32(items.length), ...items)
const flag = (name: string, value: boolean) => bytes(key(name), 'bool', value ? 1 : 0)
const effect = (name: string, on: boolean) => bytes(key(name), 'Objc', settings(flag('enab', on)))
const text = (words: string) =>
  bytes(
    u16(1),
    new Uint8Array(48),
    u16(50),
    u32(16),
    settings(bytes(key('Txt '), 'TEXT', unicode(words))),
  )

const listed = async (input: Uint8Array, dataset?: number) =>
  (await inspect(input, dataset === undefined ? {} : { dataset })).layers

it('lists names, places, groups and kinds from the bottom up', async () => {
  const divider = (type: number, blend = 'pass') =>
    ['lsct', bytes(u32(type), '8BIM', blend)] as const
  const input = withLayers([
    { name: 'Background', width: 8, height: 6, channels: filled(8, 6, [1, 2, 3]) },
    { name: '</Layer group>', blocks: [divider(3)] },
    {
      name: 'old name',
      left: -2,
      top: 3,
      width: 4,
      height: 5,
      channels: filled(4, 5, [9, 9, 9], white(20)),
      opacity: 128,
      blend: 'mul ',
      clipped: true,
      blocks: [
        ['luni', unicode('Straße 🦊')],
        ['iOpa', bytes(51, 0, 0, 0)],
        [
          'lfx2',
          bytes(
            u32(0),
            u32(16),
            settings(flag('masterFXSwitch', true), effect('DrSh', true), effect('FrFX', false)),
          ),
        ],
      ],
    },
    { name: 'folder', hidden: true, blocks: [divider(1)] },
    { name: 'words', blocks: [['TySh', text('Hello\rworld')]] },
    { name: 'curve', blocks: [['curv', new Uint8Array(4)]] },
    {
      name: 'shape',
      blocks: [
        ['SoCo', new Uint8Array(4)],
        ['vmsk', new Uint8Array(4)],
      ],
    },
    { name: 'placed', blocks: [['SoLd', new Uint8Array(4)]] },
  ])
  const expected: Partial<InspectedLayer>[] = [
    { index: 0, name: 'Background', kind: 'pixels', dataset: 1, x: 0, y: 0, width: 8, height: 6 },
    {
      index: 1,
      name: 'Straße 🦊',
      kind: 'pixels',
      dataset: 2,
      groups: ['folder'],
      // Its group is hidden.
      visible: false,
      x: -2,
      y: 3,
      width: 4,
      height: 5,
      opacity: 0.5,
      fillOpacity: 0.2,
      blend: 'multiply',
      clipped: true,
      effects: ['drop-shadow'],
    },
    { index: 2, name: 'folder', kind: 'group', visible: false, blend: 'pass-through' },
    { index: 3, name: 'words', kind: 'text', text: 'Hello world', visible: true },
    { index: 4, name: 'curve', kind: 'adjustment', adjustment: 'curves' },
    { index: 5, name: 'shape', kind: 'shape' },
    { index: 6, name: 'placed', kind: 'smart-object' },
  ]
  const layers = await listed(input)
  expect(layers?.count).toBe(7)
  expect(layers?.items).toMatchObject(expected)
  // Only the layers with pixels have a number to open.
  expect(layers?.items.map(({ dataset }) => dataset).filter(Boolean)).toEqual([1, 2])

  const { report, changes } = await convert(input, { format: 'png', dataset: 2 })
  expect(changes.map(({ code }) => code)).toContain('PARTS_NOT_DRAWN')
  for (const part of ['50%', '20%', 'multiply', 'the layer below', 'drop-shadow'])
    expect(report).toContain(part)
})

it('reads the effects of old files', async () => {
  const old = (name: string, length: number, enabled: number) => {
    const data = new Uint8Array(length)
    data[enabled] = 1
    return bytes('8BIM', name, u32(length), data)
  }
  const common = bytes('8BIMcmnS', u32(7), u32(0), 1, 0, 0)
  const effects = (first: Uint8Array) =>
    bytes(u16(0), u16(3), first, old('dsdw', 51, 38), old('oglw', 42, 41))
  const layer = (first: Uint8Array) =>
    withLayers([{ name: 'a', blocks: [['lrFX', effects(first)]] }])
  expect((await listed(layer(common)))?.items[0]?.effects).toEqual(['drop-shadow'])
  const off = common.slice()
  off[16] = 0
  expect((await listed(layer(off)))?.items[0]).not.toHaveProperty('effects')
})

it('opens a layer alone with its transparency and its mask', async () => {
  const alpha = Uint8Array.from({ length: 12 }, (_, i) => 255 - 20 * i)
  // The mask covers the two middle columns of the layer. Outside of it the layer is hidden.
  const mask = bytes(...[2, 3, 5, 5].map(u32), 0, 0, 0, 0)
  const values = Uint8Array.of(255, 128, 64, 0, 255, 255)
  const input = withLayers([
    {
      name: 'masked',
      opacity: 128,
      blocks: [['iOpa', bytes(51, 0, 0, 0)]],
      left: 2,
      top: 2,
      width: 4,
      height: 3,
      channels: [...filled(4, 3, [200, 100, 50], alpha), [-2, values, 2]],
      mask,
    },
  ])
  const { layers } = await inspect(input)
  expect(layers?.items[0]).toMatchObject({ mask: 'on', x: 2, y: 2 })
  const picture = await convert(input, { format: 'png', dataset: 1 })
  const background = '#ffffff'
  const flat = await convert(input, { format: 'png', dataset: 1, background })
  const expected = await sharp(picture.bytes).flatten({ background }).raw().toBuffer()
  const actual = await sharp(flat.bytes).raw().toBuffer()
  expect(actual.length).toBe(expected.length)
  expect(Math.max(...actual.map((v, i) => Math.abs(v - (expected[i] ?? 0))))).toBeLessThanOrEqual(1)
  expect(flat.changes.filter(({ code }) => code === 'ALPHA_FLATTENED')).toHaveLength(1)
  expect(picture.report).toContain('opacity of 50%')
  expect(picture.report).toContain('fill opacity of 20%')
  const { width, height, data } = PNG.sync.read(Buffer.from(picture.bytes))
  expect([width, height]).toEqual([4, 3])
  for (let i = 0; i < 12; i++) {
    const x = i % 4
    const covered = x === 1 || x === 2 ? (values[2 * (i >> 2) + x - 1] ?? 0) : 0
    const expected = Math.round(((alpha[i] ?? 0) * covered) / 255)
    expect(Math.abs((data[4 * i + 3] ?? 0) - expected)).toBeLessThanOrEqual(1)
    if (expected) expect([...data.subarray(4 * i, 4 * i + 3)]).toEqual([200, 100, 50])
  }
})

it('combines a drawn mask, a path and their densities like Photoshop', async () => {
  const input = await readFile('tests/fixtures/psd/mask-density-layervectormask.psd')
  const { layers } = await inspect(input)
  const pictures = await convertMany(
    input,
    Object.fromEntries(
      Array.from({ length: 6 }, (_, dataset) => [dataset, { format: 'png' as const, dataset }]),
    ),
  )
  const read = (dataset: number) =>
    PNG.sync.read(Buffer.from(pictures[dataset]?.bytes ?? new Uint8Array()))
  const merged = read(0)
  const canvas = Float64Array.from(read(1).data)
  for (const layer of layers?.items.slice(1) ?? []) {
    const { width, height, data } = read(layer.dataset ?? -1)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const from = 4 * (y * width + x)
        const to = 4 * ((y + (layer.y ?? 0)) * merged.width + x + (layer.x ?? 0))
        const share = (data[from + 3] ?? 0) / 255
        for (let c = 0; c < 3; c++)
          canvas[to + c] = (canvas[to + c] ?? 0) * (1 - share) + (data[from + c] ?? 0) * share
      }
  }
  // All layers put together by this test give the picture that Photoshop stored.
  let most = 0
  for (let i = 0; i < canvas.length; i++)
    most = Math.max(most, Math.abs((canvas[i] ?? 0) - (merged.data[i] ?? 0)))
  expect(most).toBeLessThanOrEqual(1.01)
})

it('opens layers of a 32-bit PSB, which use ZIP with prediction', async () => {
  const input = await readFile('tests/fixtures/psd/32bit5x5.psb')
  const { layers } = await inspect(input)
  expect(layers?.items.map(({ name }) => name)).toEqual([
    'Background',
    'Background copy',
    'Background copy 2',
  ])
  const picture = await convert(input, { format: 'png' })
  const { data } = PNG.sync.read(Buffer.from(picture.bytes))
  // The layer covers three pixels at the right, and it is opaque there.
  const layer = await convert(input, { format: 'png', dataset: 3 })
  const top = PNG.sync.read(Buffer.from(layer.bytes))
  expect([top.width, top.height]).toEqual([1, 3])
  for (let y = 0; y < 3; y++)
    expect([...top.data.subarray(4 * y, 4 * y + 4)]).toEqual([
      ...data.subarray(4 * (5 * (y + 1) + 4), 4 * (5 * (y + 1) + 4) + 4),
    ])
})

it('uses the chosen layer in a chain and in a program', async () => {
  const input = withLayers([
    { name: 'red', width: 8, height: 6, channels: filled(8, 6, [255, 0, 0]) },
    { name: 'blue', left: 1, top: 1, width: 3, height: 2, channels: filled(3, 2, [0, 0, 255]) },
  ])
  const chained = await openImage(input, { dataset: 2 }).file({ format: 'png' })
  const { width, height, data } = PNG.sync.read(Buffer.from(chained.bytes))
  expect([width, height, ...data.subarray(0, 4)]).toEqual([3, 2, 0, 0, 255, 255])
  await expect(convert(input, { format: 'png', dataset: 3 })).rejects.toThrow('Use 0 to 2.')
})

it('lists 5,000 layers in pages and reads little of the file', async () => {
  const tile = filled(1, 1, [1, 2, 3])
  const input = withLayers(
    Array.from({ length: 5_000 }, (_, i) => ({
      name: `Layer ${i}`,
      ...(i % 2 ? { left: i % 8, top: i % 6, width: 1, height: 1, channels: tile } : {}),
    })),
  )
  const first = await inspect(input)
  expect(first).toMatchObject({ datasetCount: 2_501, layers: { count: 5_000 } })
  expect(first.layers?.items).toHaveLength(40)
  expect(JSON.stringify(first).length).toBeLessThan(20_000)
  const { nextDataset } = first.layers ?? {}
  expect(nextDataset).toBe(21)
  const second = await listed(input, nextDataset)
  expect(second?.items[0]).toMatchObject({ index: 40 })
  const last = await listed(input, 2_500)
  expect(last?.items.at(-1)).toMatchObject({ index: 4_999, dataset: 2_500 })
  expect(last).not.toHaveProperty('nextDataset')
})

it('lists every layer once when a page ends with a layer without pixels', async () => {
  const tile = filled(1, 1, [1, 2, 3])
  const input = withLayers(
    Array.from({ length: 80 }, (_, i) => ({
      name: String(i),
      ...(i % 2 ? {} : { width: 1, height: 1, channels: tile }),
    })),
  )
  const first = await listed(input)
  expect(first?.nextDataset).toBe(21)
  const second = await listed(input, first?.nextDataset)
  expect(second?.items.map(({ index }) => index)).toEqual(
    Array.from({ length: 40 }, (_, i) => i + 40),
  )
  expect(second?.nextDataset).toBeUndefined()
})

it('reports skipped pages that have no dataset and still finds the next picture', async () => {
  const input = withLayers([
    ...Array.from({ length: 80 }, (_, i) => ({ name: String(i) })),
    { name: 'last', width: 1, height: 1, channels: filled(1, 1, [1, 2, 3]) },
  ])
  const first = await inspect(input)
  expect(first.message).toContain('no pixels and no dataset')
  expect(first.layers?.nextDataset).toBe(1)
  const last = await listed(input, first.layers?.nextDataset)
  expect(last?.items[0]).toMatchObject({ index: 80, dataset: 1 })
})

it('keeps low opacity distinct from zero and high fill distinct from full', async () => {
  const input = withLayers([
    {
      name: 'faint',
      width: 1,
      height: 1,
      channels: filled(1, 1, [200, 100, 50]),
      opacity: 1,
      blocks: [['iOpa', bytes(254, 0, 0, 0)]],
    },
  ])
  const layer = (await listed(input))?.items[0]
  expect(Math.round((layer?.opacity ?? 0) * 255)).toBe(1)
  expect(Math.round((layer?.fillOpacity ?? 1) * 255)).toBe(254)
  const { report } = await convert(input, { format: 'png', dataset: 1 })
  expect(report).toContain('opacity of 0.4%')
  expect(report).toContain('fill opacity of 99.6%')
})
