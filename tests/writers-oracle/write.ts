// Write all cases for read.py: node write.ts <folder> [zlib]
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { nodeRuntime } from '../../src/node-runtime.ts'
import { bytesOf } from '../../src/writers/tiles.ts'
import { cases, digest, fixedRuntime, samplesOf, writeCase } from './cases.ts'

const [, , folder = '', compressor] = process.argv
if (!folder) throw new Error('Name a folder for the files')
await rm(folder, { recursive: true, force: true })
const list = []
for (const item of cases) {
  const { name, format, image, options } = item
  const files = await writeCase(item, compressor === 'zlib' ? nodeRuntime : fixedRuntime)
  const path = `${name}${{ npy: '.npy', 'ome-zarr': '.ome.zarr', 'ome-tiff': '.ome.tif', tiff: '.tif', cog: '.tif' }[format]}`
  for (const [entry, bytes] of files) {
    await mkdir(dirname(join(folder, path, entry)), { recursive: true })
    await writeFile(join(folder, path, entry), bytes)
  }
  await writeFile(join(folder, `${name}.bin`), bytesOf(samplesOf(image)))
  const missing = image.missing?.map((value) => (Number.isNaN(value) ? 'NaN' : value))
  list.push({
    name,
    format,
    path,
    image: { ...image, missing },
    tile: options.tile,
    sha256: digest(files),
  })
}
await writeFile(join(folder, 'cases.json'), JSON.stringify(list, null, 1))
