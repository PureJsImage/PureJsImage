// Rebuild the Pillars of Creation cutout from the local ESA/Hubble ZIP.
// See docs-astro/public/demo-data/scientific/eagle/SOURCES.md for credit and checks.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { openZipArchive } from '../../src/archive/zip.ts'
import { FileSource } from '../../src/node-source.ts'
import { openFits } from '../../src/scientific/readers/fits.ts'
import { encodeFits } from '../../src/scientific/writers/fits.ts'
import { MemorySource } from '../../src/source.ts'

const input = process.argv[2]
if (!input) throw new Error('Pass the path to 656nmos.zip from ESA/Hubble')
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const file = await FileSource.open(input)
assert.equal(file.size, 6_389_965)
const zip = await file.read(0, file.size)
assert.equal(sha256(zip), '55a6f5f751220980e2307fae9f98d680c9e884898a48a4d0c40b687eaa91ba83')
const archive = await openZipArchive(new MemorySource(zip), {
  maxEntries: 1,
  maxMemberBytes: 10_298_880,
})
const original = await archive.read('656nmos.fits')
assert.equal(original.byteLength, 10_298_880)
assert.equal(sha256(original), '9c1c87da9e992cbaa784edca8d480afed504374ef9b7b8cc3632281427f06fe4')

const source = await openFits(original)
const image = await source.openImage(0)
assert.deepEqual(image.hdu.dimensions, [1600, 1600])
assert.equal(image.sampleType, 'float32')
assert.equal(image.bscale, 1)
assert.equal(image.bzero, 0)
const region = { x: 448, y: 640, width: 640, height: 480 }
const cutout = await encodeFits({
  dimensions: [region.width, region.height],
  sampleType: image.sampleType,
  blocks: image.readPlane({ ...region, z: 0, t: 0 }),
  header: { OBJECT: 'M16-A', INSTRUME: 'WFPC2', FILTNAM1: 'F656N' },
  comments: [
    'Jeff Hester and Paul Scowen (Arizona State University), and NASA/ESA',
    'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/',
    'https://esahubble.org/projects/fits_liberator/eagledata/',
    'https://esahubble.org/images/opo9544a/',
  ],
  history: [
    `PureJsImage crop of 656nmos.fits HDU 0 at x=${region.x}, y=${region.y} (zero-based).`,
    'Native samples in array order. WCS and ASCII table omitted.',
  ],
  checksum: true,
})

// Independent Astropy reference for the selected rows, in big-endian FITS order.
assert.equal(cutout.byteLength, 1_232_640)
assert.equal(
  sha256(cutout.subarray(2880, 2880 + region.width * region.height * 4)),
  '6e642f327c6061ed2aa2b20ed28fcd9e9db848e513b9ab36f0dc749df7eaad40',
)
const digest = sha256(cutout)
assert.equal(digest, '4e4c1e0b59021314b3a478e8174642313182d84c6cbaf0a7669e52f483b19e43')
await writeFile('docs-astro/public/demo-data/scientific/eagle/pillars-f656n.fits', cutout)
console.log(cutout.byteLength, digest)
