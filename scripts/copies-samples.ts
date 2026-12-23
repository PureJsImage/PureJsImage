// Run with node scripts/copies-samples.ts. See demo-data/app/SOURCES.md for credits.
import { mkdir, writeFile } from 'node:fs/promises'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { openImage } from '../src/index.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'
import { pdf, streamObject } from '../tests/helpers/pdf.ts'

const dir = 'docs-astro/public/demo-data/app/copies'
await mkdir(dir, { recursive: true })
const library = createNodeImageLibrary([jpegCodec])
const galaxy = await library.open('docs-astro/public/assets/readme/hubble-galaxy.jpg')
const quality = 78
const small = await galaxy.resize({ width: 348 }).jpeg({ quality }).toBuffer()
await writeFile(`${dir}/small.jpg`, small)
await writeFile(
  `${dir}/crop.jpg`,
  await galaxy.crop({ x: 148, y: 90, width: 368, height: 274 }).jpeg({ quality }).toBuffer(),
)
await writeFile(
  `${dir}/turned.jpg`,
  await galaxy.rotate(90).resize({ width: 236 }).jpeg({ quality }).toBuffer(),
)
const figure = streamObject(
  '/Subtype/Image /Width 348 /Height 236 /BitsPerComponent 8 /ColorSpace/DeviceRGB /Filter /DCTDecode',
  Buffer.from(small).toString('latin1'),
)
await writeFile(`${dir}/paper.pdf`, pdf('q 1 0 0 0.678 0.5 0.16 cm /X Do Q', figure))
const land = openImage('docs-astro/public/demo-data/app/satellite.tif')
for (const x of [0, 512]) {
  const side = land.region({ x, y: 1200, width: 1024, height: 1024 })
  const image = await side.resize({ width: 256 }).file({ format: 'jpeg', quality })
  await writeFile(dir + (x ? '/right.jpg' : '/left.jpg'), image.bytes)
}
