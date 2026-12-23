import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibraryForPlatform } from '../src/image-core.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'

// The copies remain under the terms in public/demo-data/old-faithful.md,
// scientific/SOURCES.md and the scientific/eagle and scientific/leica credits.
const project = await realpath(fileURLToPath(new URL('../', import.meta.url)))
const destination = process.argv[2]
if (!destination || process.argv.length !== 3)
  throw new Error('Pass a new folder outside this checkout, e.g. /tmp/example/experiment')
const directory = resolve(destination)
const parent = await realpath(dirname(directory))
if (parent === project || parent.startsWith(project + sep))
  throw new Error('Choose a location outside this checkout')
await mkdir(directory, { mode: 0o700 })

async function put(name: string, data: string | Uint8Array) {
  const path = join(directory, name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, data, { flag: 'wx', mode: 0o600 })
}

async function checked(name: string, sha: string) {
  const bytes = await readFile(join(project, name))
  if (createHash('sha256').update(bytes).digest('hex') !== sha)
    throw new Error(`Unexpected ${name}`)
  return bytes
}

const photo = await checked(
  'docs-astro/public/demo-data/old-faithful.jpg',
  '8690b13050d770bfec34c931183d5a36c5de6564db83a6cfbae7d9750102d3b1',
)
await put('old-faithful.jpg', photo)
await put('renamed/no-suffix', photo)
const samples = 'docs-astro/public/demo-data/scientific/'
await put(
  'hela-z.gsf',
  await checked(
    `${samples}hela/hela-z.gsf`,
    '78606caae4d42d2d9cdb00ff7f84251f5f6f9b8cabc0851354dcb9028a2968a8',
  ),
)
await put(
  'pillars-f656n.fits',
  await checked(
    `${samples}eagle/pillars-f656n.fits`,
    '4e4c1e0b59021314b3a478e8174642313182d84c6cbaf0a7669e52f483b19e43',
  ),
)
const stack = await checked(
  `${samples}leica/dendrites.lif.gzip`,
  '4c607c4d45d4cf10602bf78119bba5df1d133a6be568ebdbbe96cde0c9780d16',
)
await put('dendrites.lif', gunzipSync(stack, { maxOutputLength: 7348999 }))
const header = await checked(
  `${samples}apple/square.hdr`,
  'f3265d442f40fb2c06130a5e02482d323f7582b6d9fe90e12a60cf8580ad733c',
)
await put('apple/square.hdr', header)
await put(
  'apple/square.bin',
  await checked(
    `${samples}apple/square.bin`,
    'd8613fd203822c09b4b079c6966ba3a8824a379c3cfb9a2902a7bf5e14b8a7ee',
  ),
)
await put('missing/square.hdr', header)

// All the remaining controls are synthetic. The imzML pair shares a UUID.
const fixtures = 'tests/fixtures/scientific-containers/'
await put(
  'ions.imzML',
  await checked(
    `${fixtures}ions.imzML`,
    '835dbf0bc95a9e1e1c34a730daab7c0e970d4cfd18bdb5e598f8d86895b22d07',
  ),
)
await put(
  'ions.ibd',
  await checked(
    `${fixtures}ions.ibd`,
    '3ac89edf220e145c6421c1684ff1d37e84d4e6695cd8d1db029c1954ecbe16e5',
  ),
)
await put('notes.txt', 'Synthetic controls and local scientific demo files.\n')
await put('broken.gsf', 'Gwyddion Simple Field 1.0\nXRes = 3\nYRes = 2\n\0')
for (const [index, name] of ['a', 'b', 'changed-spacing'].entries()) {
  const values = Float32Array.from({ length: 6 }, (_, i) => index * 10 + i)
  await put(
    `controls/${name}.gsf`,
    encodeGsf({
      values,
      width: 3,
      height: 2,
      xReal: index === 2 ? 6 : 3,
      yReal: 2,
      xyUnit: 'm',
      valueUnit: 'V',
    }),
  )
}

const images = createImageLibraryForPlatform([pngCodec], nodePlatform)
const pixels = Uint8Array.from({ length: 6 * 4 * 3 }, (_, i) => (i * 13) % 256)
await put(
  'map/grid.png',
  await images.fromRaw(pixels, { width: 6, height: 4, format: 'rgb8' }).png().toUint8Array(),
)
await put('map/grid.pgw', '2\n0\n0\n-2\n101\n199\n')

const store = 'tiny.ome.zarr/'
await put(`${store}.zgroup`, JSON.stringify({ zarr_format: 2 }))
await put(
  `${store}.zattrs`,
  JSON.stringify({
    multiscales: [
      {
        name: 'synthetic',
        version: '0.4',
        axes: ['z', 'y', 'x'].map((name) => ({ name, type: 'space', unit: 'micrometer' })),
        datasets: [{ path: '0', coordinateTransformations: [{ type: 'scale', scale: [2, 1, 1] }] }],
      },
    ],
  }),
)
await put(
  `${store}0/.zarray`,
  JSON.stringify({
    zarr_format: 2,
    shape: [3, 2, 3],
    chunks: [1, 2, 3],
    dtype: '|u1',
    order: 'C',
    filters: null,
    compressor: null,
    fill_value: 0,
    dimension_separator: '.',
  }),
)
for (let z = 0; z < 3; z++)
  await put(
    `${store}0/${z}.0.0`,
    Uint8Array.from({ length: 6 }, (_, i) => z * 10 + i),
  )
console.log(
  `Created ${directory}. See docs/inspect-preview-scan.md for sources and expected results.`,
)
