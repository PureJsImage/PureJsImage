import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { defineBlock } from '../../../src/blocks/definitions.ts'
import { inspect } from '../../../src/inspect/node.ts'
import type { Inspection } from '../../../src/inspect/types.ts'
import { everyFormat } from '../every-format.ts'
import type { Engine, Json, TestInput } from './engine.ts'
import { npy, png, type Raster, sceneRaster, tiff } from './files.ts'
import { type RandomFile, seeded, seedOf, whole } from './random.ts'

const root = join(import.meta.dirname, '../../..')
const site = 'docs-astro/public/'

function real(path: string, width: number, height: number, color: boolean, open: Json = {}) {
  const data = new Uint8Array(readFileSync(join(root, path)))
  const name = basename(path)
  const level = open.level ? ` level ${open.level}` : ''
  return { id: name + level, input: { name, data }, open, width, height, color }
}
function made(
  name: string,
  data: Uint8Array,
  { width, height, channels }: Raster,
  open: Json = {},
) {
  return { id: name, input: { name, data }, open, width, height, color: channels === 3 }
}

/** Twelve small images with different storage, sample types and gaps. */
export function randomFiles(): readonly RandomFile[] {
  const planes = [0, 1, 2].map((turn) => sceneRaster('int16', 230, 170, 1, turn))
  const stack = sceneRaster('int16', 230, 170)
  const strip = sceneRaster('uint16', 310, 205)
  const deep = sceneRaster('uint16', 190, 240, 3)
  const bands = sceneRaster('float64', 150, 280, 5)
  const store = 'tests/fixtures/scientific-ome-zarr/idr0062-6001240-v0.5'
  return [
    real(`${site}assets/readme/hubble-nebula.jpg`, 720, 480, true),
    real(`${site}fixtures/exif/orientation-6.jpg`, 384, 256, true),
    real('benchmark/corpus/files/webp-lossless-tux-386x395.webp', 386, 395, true),
    real(`${site}fixtures/astronomy/m51-f814w.fits`, 384, 320, false),
    real(`${site}demo-data/scientific/hela/hela-z.gsf`, 300, 300, false),
    real('tests/fixtures/program-checks/holes.tif', 240, 180, false),
    real('tests/fixtures/program-checks/levels.tif', 640, 480, false, { level: 1 }),
    real('tests/fixtures/cog/showcase-subifd-deflate-rotated.tif', 2048, 1024, true),
    made('rgb16.png', png(deep).bytes, deep),
    made('one-strip.tif', tiff(strip), strip),
    made('five-bands.tif', tiff(bands, { tile: 64, deflate: true }), bands),
    made('stack.npy', npy(stack, planes), stack, { axes: ['axis2', 'axis1'], at: { axis0: 1 } }),
    {
      id: basename(store),
      input: { name: basename(store), data: join(root, store) },
      open: { dataset: 0, at: { c: 1, z: 118 } },
      width: 271,
      height: 275,
      color: false,
    },
  ]
}

/** Choose a plane of any file from what `inspect` says. Returns nothing for a file without one. */
async function planeOf(
  engine: Engine,
  id: string,
  input: TestInput,
  { image, datasets, reader }: Inspection,
  random: () => number,
): Promise<RandomFile | undefined> {
  const planes = datasets.filter(({ operations }) => operations.includes('preview'))
  const plane = image ? undefined : planes[whole(random, 0, planes.length - 1)]
  const width = image?.displayWidth ?? plane?.width
  const height = image?.displayHeight ?? plane?.height
  if (!width || !height) return
  const axes = plane?.axes ?? []
  const named = axes.filter(({ id }) => id === 'x' || id === 'y')
  // Without the usual names, the last two axes are the picture.
  const others = named.length === 2 ? axes.filter((a) => !named.includes(a)) : axes.slice(0, -2)
  const at = Object.fromEntries(others.map((axis) => [axis.id, whole(random, 0, axis.length - 1)]))
  const open = {
    ...(reader ? { reader: reader.id } : {}),
    ...(plane ? { dataset: plane.index, ...(others.length ? { at } : {}) } : {}),
  }
  const kinds = plane?.components?.map(({ kind }) => kind).join() ?? ''
  const first = { region: { x: 0, y: 0, width: 1, height: 1 } }
  const { answers } = await engine.run(input, [{ open, steps: [first], want: 'pixels' }])
  const result = answers[0]?.result
  const components = result?.kind === 'pixels' ? result.components : 1
  const color = image ? components > 2 : /^red,green,blue(?:,alpha)?$/u.test(kinds)
  return { id, input, open, width, height, color }
}

/** Inspect a file and choose a plane with a seed. Returns nothing for a file without one. */
export async function inspectedFile(engine: Engine, id: string, input: TestInput, seed: number) {
  const { data, name, companions } = input
  const found = await inspect(data, { name, ...(companions ? { companions } : {}) })
  return planeOf(engine, id, input, found, seeded(seedOf(id, seed)))
}

/** A small file of every format that `inspect` opens. */
export const formatFiles = (engine: Engine, seed: number) =>
  everyFormat.map(({ id, input }) => ({
    id,
    async open() {
      const { primary, companions } = await input()
      const file = { name: primary.name ?? id, data: primary.source }
      return inspectedFile(engine, id, { ...file, ...(companions ? { companions } : {}) }, seed)
    },
  }))

/** Custom blocks whose result shows at once when a tile gets the wrong neighbours. */
export const customBlocks = [
  defineBlock({
    name: 'check.shift',
    neighbours: 5,
    parameters: {
      dx: { type: 'integer', minimum: -5, maximum: 5, default: 2 },
      dy: { type: 'integer', minimum: -5, maximum: 5, default: -3 },
    },
    run(input, output, { dx, dy }, { width, height, start, stride }) {
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          output[y * width + x] = input[start + (y + dy) * stride + x + dx] ?? 0
    },
  }),
  defineBlock({
    name: 'check.maximum',
    neighbours: 7,
    parameters: { radius: { type: 'integer', minimum: 1, maximum: 7, default: 2 } },
    run(input, output, { radius }, { width, height, start, stride }) {
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          let largest = Number.NEGATIVE_INFINITY
          for (let row = -radius; row <= radius; row++)
            for (let column = -radius; column <= radius; column++) {
              const value = input[start + (y + row) * stride + x + column] ?? 0
              if (value > largest) largest = value
            }
          output[y * width + x] = largest === Number.NEGATIVE_INFINITY ? Number.NaN : largest
        }
    },
  }),
  defineBlock({
    name: 'check.negative',
    neighbours: 0,
    parameters: {},
    run(input, output, _, { width, height, start, stride }) {
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          output[y * width + x] = -(input[start + y * stride + x] ?? 0)
    },
  }),
]
