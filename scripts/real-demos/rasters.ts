// Opt-in only. Pass a scratch directory to reuse verified downloads on later runs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { openZipArchive } from '../../src/archive/zip.ts'
import { FileSource } from '../../src/node-source.ts'
import { MemorySource } from '../../src/source.ts'
import { readRasterInput } from './raster-input.ts'

const cache = process.argv[2] ?? ''
if (!cache) throw new Error('Pass a download cache directory outside the checkout.')
await mkdir(cache, { recursive: true })
const output = 'docs-astro/public/demo-data/scientific'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

// This is one known local header and its raw deflate data, not a whole ZIP.
const record = await readRasterInput(cache, 'hela-record.bin')
const header = new DataView(record.buffer, record.byteOffset, record.byteLength)
assert.equal(header.getUint32(0, true), 0x04034b50)
assert.equal(header.getUint16(6, true), 0)
assert.equal(header.getUint16(8, true), 8)
assert.equal(header.getUint32(18, true), 246_922)
assert.equal(header.getUint32(22, true), 360_324)
const end = 30 + header.getUint16(26, true)
assert.equal(
  new TextDecoder().decode(record.subarray(30, end)),
  'SNOM - HeLa/Hela1/SNOM/1660wavenumber/2021-10-26 153525 PH cellfound/2021-10-26 153525 PH cellfound Z raw.gsf',
)
const compressed = record.subarray(end + header.getUint16(28, true))
assert.equal(compressed.length, 246_922)
const gsf = inflateRawSync(compressed, { maxOutputLength: 360_324 })
assert.equal(gsf.length, 360_324)
assert.equal(crc32(gsf), header.getUint32(14, true))
assert.equal(hash(gsf), '78606caae4d42d2d9cdb00ff7f84251f5f6f9b8cabc0851354dcb9028a2968a8')

const hdr = await readRasterInput(cache, 'square.hdr')
const square = await readRasterInput(cache, 'square')

// The pinned TIFF is a single uncompressed strip of 1024 × 1024 palette indices.
const zip = await FileSource.open(join(output, 'patches/image76.zip'))
assert(zip.size < 2_000_000)
const pair = await openZipArchive(new MemorySource(await zip.read(0, zip.size)), {
  maxEntries: 3,
  maxMemberBytes: 3_000_000,
  maxTotalDecodedBytes: 4_000_000,
})
const mask = await pair.read('labels.tif')
assert.equal(hash(mask), 'd679cf9ed4db76481cb16eabd24588095f19c7ef979fc9ec3327dbcc95e55884')
const classes = new Uint8Array(256 * 256)
for (let y = 0; y < 256; ++y) {
  const row = 1696 + (y + 80) * 1024 + 80
  for (let x = 0; x < 256; ++x) classes[256 * y + x] = mask[row + x] ? 1 : 0
}
assert.equal(hash(classes), '446f9117129b0dcaf9c89e3790ceb5d8a23011fe060a684d2bd342a127a6fdea')
const legend = new TextEncoder().encode(`ENVI
description = {Image 76 manual nuclei by Johanna Jukkala and Guillaume Jacquemet (2023).
Source: https://doi.org/10.5281/zenodo.7949940
CC BY 4.0 https://creativecommons.org/licenses/by/4.0/
PureJsImage cropped at 80,80 and merged all nonzero IDs into one class.}
samples = 256
lines = 256
bands = 1
header offset = 0
file type = ENVI Classification
data type = 1
interleave = bsq
byte order = 0
classes = 2
class names = { Background, Nucleus }
class lookup = { 22, 26, 53, 89, 232, 196 }
`)
for (const [name, bytes] of [
  ['hela/hela-z.gsf', gsf],
  ['apple/square.bin', square],
  ['apple/square.hdr', hdr],
  ['nuclei/foreground.dat', classes],
  ['nuclei/foreground.hdr', legend],
] as const) {
  await mkdir(join(output, name.split('/')[0] ?? ''), { recursive: true })
  await writeFile(join(output, name), bytes)
  console.log(name, bytes.length, hash(bytes))
}
