// Opt-in only. Pass a scratch directory to reuse verified downloads on later runs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { openZipArchive } from '../../src/archive/zip.ts'
import { FileSource } from '../../src/node-source.ts'
import { MemorySource } from '../../src/source.ts'

const cache = process.argv[2] ?? ''
if (!cache) throw new Error('Pass a download cache directory outside the checkout.')
await mkdir(cache, { recursive: true })
const output = 'docs-astro/public/demo-data/scientific'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const range = '226757905-227004965'

async function input(name: string, url: string, size: number, digest: string, partial = false) {
  const path = join(cache, name)
  if (existsSync(path)) {
    const source = await FileSource.open(path)
    assert.equal(source.size, size)
    const bytes = await source.read(0, size)
    assert.equal(hash(bytes), digest, name)
    return bytes
  }
  const response = await fetch(url, {
    headers: {
      'user-agent': 'PureJsImage (https://github.com/PureJsImage/PureJsImage)',
      'accept-encoding': 'identity',
      ...(partial ? { range: `bytes=${range}` } : {}),
    },
    signal: AbortSignal.timeout(45_000),
  })
  assert.equal(response.status, partial ? 206 : 200)
  if (partial) assert.equal(response.headers.get('content-range'), `bytes ${range}/1018979977`)
  assert(response.body)
  const data = new Uint8Array(size)
  let length = 0
  for await (const chunk of response.body) {
    data.set(chunk, length)
    length += chunk.length
  }
  assert.equal(length, size)
  assert.equal(hash(data), digest, name)
  await writeFile(path, data, { flag: 'wx' })
  return data
}

// This is one known local header and its raw deflate data, not a whole ZIP.
const record = await input(
  'hela-record.bin',
  'https://zenodo.org/records/15789575/files/SNOM%20-%20HeLa.zip?download=1',
  247_061,
  'd90f526342ee15e3b4de6d03d3708558bdc26903fe7d829ca93859ff335c1be1',
  true,
)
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

const apple = 'https://zenodo.org/api/records/20719557/files/'
const hdr = await input(
  'square.hdr',
  `${apple}square.hdr/content`,
  991,
  'f3265d442f40fb2c06130a5e02482d323f7582b6d9fe90e12a60cf8580ad733c',
)
const square = await input(
  'square',
  `${apple}square/content`,
  1_966_080,
  'd8613fd203822c09b4b079c6966ba3a8824a379c3cfb9a2902a7bf5e14b8a7ee',
)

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
description = {Manual nuclei from Jukkala and Jacquemet, Zenodo 7949940, CC BY 4.0. Crop at 80,80. Nonzero IDs merged.}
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
