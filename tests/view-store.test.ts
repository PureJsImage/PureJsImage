import { readFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { type ImageView, openImage, zarrStore } from '../src/blocks/node.ts'

const file = (name: string) =>
  openImage(readFileSync(`tests/fixtures/program-checks/${name}`), { name })
let view: ImageView | undefined
afterEach(() => view?.close())

async function storeOf(
  chain: ReturnType<typeof file> | ReturnType<ReturnType<typeof file>['blur']>,
) {
  view = await chain.view()
  const store = zarrStore(view)
  const json = async (key: string) => JSON.parse(new TextDecoder().decode(await store.get(key)))
  return { view, store, json }
}

it('gives the channels of a tile one after another, and nothing for other names', async () => {
  const chain = file('colors.tif')
  const { store, json } = await storeOf(chain)
  const { width, height, data } = await chain.pixels()
  expect(await json('0/zarr.json')).toMatchObject({
    shape: [3, height, width],
    data_type: 'uint16',
    chunk_grid: { configuration: { chunk_shape: [3, 256, 256] } },
    codecs: [{ name: 'bytes', configuration: { endian: 'little' } }],
  })
  const chunk = await store.get('/0/c/0/0/0')
  if (!chunk) throw new Error('There is no chunk')
  const found = new Uint16Array(chunk.buffer, chunk.byteOffset, chunk.length / 2)
  expect(found).toHaveLength(3 * 256 * 256)
  for (const [c, x, y] of [
    [0, 0, 0],
    [1, 89, 0],
    [2, 45, 69],
  ] as const)
    expect(found[(c * 256 + y) * 256 + x]).toBe(data[(y * width + x) * 3 + c])
  // Outside the image, a chunk is filled.
  expect(found[width]).toBe(0)
  for (const key of ['0/c/1/0/0', '0/c/0/0/1', '0/c/0/0', '1/zarr.json', '.zgroup', '0/.zarray'])
    expect(await store.get(key), key).toBeUndefined()
})

it('gives every level the type of level 0 and its own place', async () => {
  // At a quarter of the size this blur does nothing, and the level keeps the type of the file.
  const region = { x: 11, y: 7, width: 601, height: 461 }
  const chain = openImage(readFileSync('tests/fixtures/program-checks/levels.tif'), { region })
  const { view, store, json } = await storeOf(chain.blur({ sigma: 1 }))
  const types = await Promise.all(
    view.levels.map(async (_, level) => (await view.tile({ level, x: 0, y: 0 })).pixels()),
  )
  expect(new Set(types.map(({ sampleType }) => sampleType)).size).toBe(2)
  const { attributes } = await json('zarr.json')
  const [{ datasets }] = attributes.ome.multiscales
  expect(datasets).toHaveLength(view.levels.length)
  for (const [level, { width, height }] of view.levels.entries()) {
    expect(await json(`${level}/zarr.json`)).toMatchObject({
      data_type: 'float32',
      shape: [height, width],
    })
    const chunk = await store.get(`${level}/c/0/0`)
    if (!chunk) throw new Error('There is no chunk')
    const samples = new Float32Array(chunk.buffer, chunk.byteOffset, chunk.length / 4)
    expect(samples).toHaveLength(256 * 256)
    expect(samples[0]).toBe(types[level]?.data[0])
  }
  // Rasterio places the first centre at (500115, 4199925) in metres.
  // The half-size centre is 5 m west and north. Zarr counts rows down from zero.
  const [scale, translation] = datasets[1].coordinateTransformations
  expect([scale.scale, translation.translation]).toEqual([
    [20, 20],
    [-5, 500110],
  ])
})

it('fails when a tile cannot be made, instead of showing an empty one', async () => {
  const { view, store } = await storeOf(file('levels.tif'))
  await store.get('zarr.json')
  await view.close()
  await expect(store.get('0/c/0/0')).rejects.toThrow('closed')
})

it.each([
  ['uint8', 0, 255],
  ['int16', -32768, 32767],
] as const)(
  'does not round a present preview value to a %s fill value',
  async (type, low, high) => {
    const original = await file('levels.tif').view({ tileSize: 64 })
    view = original
    const store = zarrStore({
      ...original,
      kind: 'values',
      async tile(at) {
        const tile = await original.tile(at)
        return {
          ...tile,
          pixels: () => ({
            ...tile.pixels(),
            ...(!at.level
              ? {
                  sampleType: type,
                  components: [{ id: 'value', missing: [low, low + 1, high - 1, high] }],
                  data:
                    type === 'uint8'
                      ? new Uint8Array(tile.width * tile.height)
                      : new Int16Array(tile.width * tile.height),
                }
              : {
                  sampleType: 'float32' as const,
                  components: [{ id: 'value' }],
                  data: Float32Array.from({ length: tile.width * tile.height }, (_, i) =>
                    i % 2 ? high - 0.1 : low + 0.1,
                  ),
                }),
          }),
        }
      },
    })
    const bytes = await store.get('1/c/0/0')
    const wanted =
      type === 'uint8'
        ? Uint8Array.of(2, 253)
        : new Uint8Array(Int16Array.of(low + 2, high - 2).buffer)
    expect(bytes?.slice(0, wanted.length)).toEqual(wanted)
  },
)

it('avoids the stored float32 value of a decimal marker when writing a view', async () => {
  const original = await file('levels.tif').view({ tileSize: 64 })
  view = original
  const store = zarrStore({
    ...original,
    kind: 'values',
    async tile(at) {
      const tile = await original.tile(at)
      const size = tile.width * tile.height
      return {
        ...tile,
        pixels: () => ({
          ...tile.pixels(),
          ...(!at.level
            ? {
                sampleType: 'float32' as const,
                components: [{ id: 'value', missing: [0.1] }],
                data: new Float32Array(size),
              }
            : {
                sampleType: 'float64' as const,
                components: [{ id: 'value' }],
                data: new Float64Array(size).fill(0.1),
              }),
        }),
      }
    },
  })
  const bytes = await store.get('1/c/0/0')
  if (!bytes) throw Error('Expected a chunk')
  const value = new DataView(bytes.buffer, bytes.byteOffset).getFloat32(0, true)
  expect(value).toBeLessThan(Math.fround(0.1))
  expect(value).toBeCloseTo(0.1, 7)
})
