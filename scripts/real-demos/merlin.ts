// Run from the repository root with the cached 20200518 165148.zip (Zenodo 5113449).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { merlinMibSha, merlinHdrSha } from '../../docs-astro/src/scripts/four-d-stem-types.ts'
import { openZipArchive } from '../../src/archive/zip.ts'
import { FileSource } from '../../src/node-source.ts'

const path = process.argv[2]
if (!path) throw new Error('Pass the original 20200518 165148.zip from Zenodo record 5113449.')
const source = await FileSource.open(path)
assert.equal(source.size, 176_555_935)
const sha = createHash('sha256')
const md5 = createHash('md5')
for (let pos = 0; pos < source.size; pos += 1_048_576) {
  const block = await source.read(pos, Math.min(1_048_576, source.size - pos))
  sha.update(block)
  md5.update(block)
}
assert.equal(sha.digest('hex'), 'c9ab6d029607de333917bdad614c74aef188e170797c41da13a1202dd86e31eb')
assert.equal(md5.digest('hex'), '1b7650d5ed35685cb0c6326c22663c28')

// Each numbered member contains two 128-position rows. Verify the complete
// archive above, then decompress and check the CRC of one member at a time.
const zip = await openZipArchive(source, {
  maxEntries: 66,
  maxMemberBytes: 16_875_520,
  maxTotalDecodedBytes: 64 * 16_875_520 + 2_048,
})
const original = new TextDecoder().decode(await zip.read('20200518 165148/default.hdr'))
assert.match(original, /Frames in Acquisition \(Number\):\t16384\r\n/u)
assert.match(original, /Frames per Trigger \(Number\):\t128\r\n/u)
const frameBytes = 384 + 256 * 256
const crop = new Uint8Array(12 * 12 * frameBytes)
for (let member = 39; member <= 44; member++) {
  const rows = await zip.read(`20200518 165148/default${member}.mib`)
  assert.equal(rows.length, 256 * frameBytes)
  for (let row = 0; row < 2; row++) {
    const y = (member - 39) * 2 + row
    const start = (128 * row + 35) * frameBytes
    crop.set(rows.subarray(start, start + 12 * frameBytes), y * 12 * frameBytes)
  }
}
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
assert.equal(digest(crop), '4760bb70737395366de0bdda01e55777eb53c5325efc150418983796f2d5ee0c')

// Keep the original frame headers. The acquisition HDR has workstation paths
// and the full scan shape, so supply only the cropped geometry and credit.
const hdr = new TextEncoder().encode(
  'HDR\nFrames per Trigger (Number):\t12\nFrames in Acquisition (Number):\t144\n' +
    'Source:\tAchim Strauch, Alexander Clausen, Dieter Weber and Knut Müller-Caspary (2021). https://doi.org/10.5281/zenodo.5113449\n' +
    'License:\tCC BY 4.0 https://creativecommons.org/licenses/by/4.0/\n' +
    'Changes:\tSrTiO3 scan crop [35,47) x [76,88). Original detector frames. New scan header.\nEnd\tHDR\n',
)
const gzip = gzipSync(crop, { level: 9 })
assert.equal(digest(gzip), merlinMibSha)
assert.equal(digest(hdr), merlinHdrSha)
const directory = 'docs-astro/public/demo-data/scientific/merlin'
await mkdir(directory, { recursive: true })
await writeFile(`${directory}/sto.mib.gzip`, gzip)
await writeFile(`${directory}/sto.hdr`, hdr)
console.log('sto.mib.gzip', gzip.length, digest(gzip))
console.log('sto.hdr', hdr.length, digest(hdr))
