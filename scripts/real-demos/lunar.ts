// Rebuild from the original Zenodo file. See demo-data/scientific/lunar/SOURCES.md.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { open, writeFile } from 'node:fs/promises'
import { readLunarData } from '../../docs-astro/src/scripts/measurements/lunar-data.ts'
import { nativeLittleEndian } from '../../src/scientific/numeric-tile.ts'
import { encodeAsdf } from '../../src/scientific/writers/asdf.ts'
import { MemorySource } from '../../src/source.ts'

const input = process.argv[2]
if (!input) throw new Error('Pass the original FigS3_merrillite_context.bcf')
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const file = await open(input, 'r')
const source = Buffer.alloc(4_755_736)
try {
  assert.equal((await file.stat()).size, source.length)
  let offset = 0
  while (offset < source.length) {
    const { bytesRead } = await file.read(source, offset, source.length - offset, offset)
    assert(bytesRead > 0)
    offset += bytesRead
  }
} finally {
  await file.close()
}
assert.equal(sha256(source), '4212213188f9b67bcd6458cc19d1cd2e59c7616fcc2cc6227a1ad39721980d22')
assert(nativeLittleEndian, 'Use a little-endian machine to reproduce the published bytes.')
const data = await readLunarData(new MemorySource(source), false)
const { width, height, pixels, counts, origin, step } = data
assert.equal(width, 452)
assert.equal(height, 464)
assert.equal(origin, -0.472597255)
assert.equal(step, 0.010001)
assert.equal(counts.length, 2048)
assert(counts instanceof Uint32Array)
assert.equal(data.mapAvailable, false)
// RosettaSciIO 0.16.0, canonical big-endian uint16 and uint32 bytes.
assert.equal(
  sha256(Buffer.copyBytesFrom(pixels).swap16()),
  '3ec8646a17ba5e4defb789a6f0f65ae3651187b8825017d4bdde886e9ca95c75',
)
assert.equal(
  sha256(Buffer.copyBytesFrom(counts).swap32()),
  '3f56561ce06c507d18af3a9c7f1a8053a41b261f6c3a395b6f4803d0be130ec2',
)

const asdf = Buffer.from(
  await encodeAsdf({
    arrays: [
      { name: 'HAADF', shape: [height, width], values: pixels },
      { name: 'SpectrumData0', shape: [counts.length], values: counts },
      { name: 'energy_keV_origin_step', shape: [2], values: Float64Array.of(origin, step) },
    ],
  }),
)
const header = asdf.indexOf('%YAML')
assert(header > 0)
const credit =
  Buffer.from(`# Katherine D. Burgess, Brittany A. Cymes, Rhonda M. Stroud (Stoud on Zenodo), 2023
# Hydrogen-bearing vesicles in space weathered lunar calcium-phosphates
# https://doi.org/10.5281/zenodo.8403583 | https://doi.org/10.1038/s43247-023-01060-5
# CC BY 4.0 https://creativecommons.org/licenses/by/4.0/
# FigS3_merrillite_context.bcf to ASDF. Only image/0, SpectrumData0 and its keV calibration.
# Stored aggregate only. No spatial spectra or registration.
`)
const out = Buffer.concat([asdf.subarray(0, header), credit, asdf.subarray(header)])
assert.deepEqual(await readLunarData(new MemorySource(out), true), data)
assert.equal(sha256(out), 'c6f42a8bfd352de0a32a885af799c1cfcb4c830dff15c37ec3e2576f476b3a7f')
await writeFile('docs-astro/public/demo-data/scientific/lunar/apollo-79221.asdf', out)
console.log(out.byteLength, sha256(out))
