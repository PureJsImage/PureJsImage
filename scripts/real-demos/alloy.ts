// Rebuild the detector-only NRRD from the original Figure 10 files. See alloy/SOURCES.md.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { open, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const directory = process.argv[2]
if (!directory) throw new Error('Pass a directory containing the two original Figure 10 files.')
const stem = join(directory, 'Fig10_EDS_AlTiNbMoCr_as-sintered')
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

async function original(extension: string, size: number, digest: string) {
  const file = await open(`${stem}.${extension}`, 'r')
  try {
    assert.equal((await file.stat()).size, size)
    const bytes = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset)
      assert(bytesRead > 0)
      offset += bytesRead
    }
    assert.equal(sha256(bytes), digest)
    return bytes
  } finally {
    await file.close()
  }
}

const spd = await original(
  'spd',
  56_321_068,
  '1b106fa2a4e1ad0b3cb9df4c16e2303b586359c2368b05ce36233f07a1adc8b7',
)
const spc = await original(
  'spc',
  20_994,
  '12d8c0ff9d0cc0ec82232fa91a47ce1b954f8e3827065d617fd39b35407c6c65',
)
const width = 256,
  height = 200,
  bins = 1100,
  start = 1068
assert.equal(spd.toString('ascii', 0, 16), 'MAPSPECTRA_DATA\0')
assert.deepEqual(
  Array.from({ length: 8 }, (_, i) => spd.readUInt32LE(16 + i * 4)),
  [1001, width * height, width, height, bins, 1, start, 10],
)
assert.equal(spc.readFloatLE(0), Math.fround(0.7))
assert.equal(spc.readUInt32LE(28), 3840)
assert.equal(spc.readUInt16LE(32), bins)
assert.equal(spc.readUInt32LE(384), 10)
assert.equal(spc.readFloatLE(448), 0)

// For this acquisition only, the stored whole-field spectrum equals the spatial sum.
const total = new Uint32Array(bins)
for (let offset = start; offset < spd.length; offset += bins) {
  for (let i = 0; i < bins; i++) total[i] = (total[i] ?? 0) + spd.readUInt8(offset + i)
}
for (let i = 0; i < bins; i++) assert.equal(total[i], spc.readUInt32LE(3840 + 4 * i))

const crop = Buffer.alloc(64 * 64 * bins)
for (let y = 0; y < 64; y++) {
  const row = start + ((64 + y) * width + 184) * bins
  crop.set(spd.subarray(row, row + 64 * bins), y * 64 * bins)
}
assert.equal(sha256(crop), '4da2864d025c3524cec4acceaa45f6d89208eb22f8b16692f11f0523ec70c7a7')

// Use ASCII in the NRRD header. The source note includes the creator's full spelling.
const header = `NRRD0005
# Jiri Kozlik (ORCID 0000-0001-5722-2243), https://doi.org/10.5281/zenodo.13834660
# CC BY 4.0 https://creativecommons.org/licenses/by/4.0/
# Figure 10 SPD crop x=[184,248), y=[64,128), all bins. Energy from SPC.
content: AlTiNbMoCr as-sintered EDS counts
type: uint8
dimension: 3
sizes: 1100 64 64
labels: "energy" "x" "y"
units: "keV" "pixel" "pixel"
spacings: 0.01 1 1
axis mins: 0 184 64
centers: node node node
encoding: gzip

`
const output = Buffer.concat([Buffer.from(header), gzipSync(crop, { level: 9 })])
assert.equal(sha256(output), 'a8032d9becfb934914398074252210050243c3b2f2aadd3b168909c16ee248df')
await writeFile('docs-astro/public/demo-data/scientific/alloy/fig10-crop.nrrd', output)
console.log(output.length, sha256(output))
