/**
 * Render the HeLa height map shown next to the homepage height measurement.
 *
 *   node scripts/render-hela-heights.ts
 *
 * The script reads the unmodified hela-z.gsf with PureJsImage, colors it with the
 * explorer defaults (viridis, 1st to 99th percentile, relief at 315°, 45°, 0.5),
 * doubles it with Lanczos and writes a WebP. The page draws the two points on top.
 * It needs no network access. No test runs it.
 * Scan by Marxer et al. (2025), https://doi.org/10.5281/zenodo.15789575, CC BY 4.0.
 */
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { webpCodec } from '../src/codec-entries/webp.ts'
import { createImageLibrary } from '../src/index.ts'
import { renderScientificPlane } from '../src/scientific/index.ts'
import { createScientificPathContext } from '../src/scientific/node.ts'
import { gsfReader } from '../src/scientific/readers/gsf.ts'

const folder = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'docs-astro/public/demo-data/scientific/hela',
)
const output = { width: 600, height: 600, quality: 80 } as const

const file = await gsfReader.open(await createScientificPathContext(join(folder, 'hela-z.gsf')))
let rgb: Uint8Array
let width: number
let height: number
try {
  const dataset = await file.openDataset('surface')
  const display = await renderScientificPlane(dataset, {
    plane: { displayAxes: ['x', 'y'], fixedIndices: [] },
    range: { mode: 'percentile', low: 1, high: 99 },
    palette: 'viridis',
    relief: { azimuth: 315, elevation: 45, strength: 0.5 },
  })
  width = display.width
  height = display.height
  rgb = new Uint8Array(width * height * 3)
  for await (const block of display.pixels) {
    try {
      if (block.format !== 'rgb8')
        throw new Error(`Expected rgb8 display blocks, got ${block.format}`)
      for (let row = 0; row < block.height; row += 1) {
        const start = row * block.stride
        const target = ((block.y - display.y + row) * width + block.x - display.x) * 3
        rgb.set(block.data.subarray(start, start + block.width * 3), target)
      }
    } finally {
      block.release?.()
    }
  }
} finally {
  await file.close?.()
}

const images = createImageLibrary([webpCodec])
const webp = await images
  .fromRaw(rgb, { width, height, format: 'rgb8', ownership: 'borrow' })
  .resize({ width: output.width, height: output.height, kernel: 'lanczos3' })
  .webp({ quality: output.quality })
  .toBuffer()
const outputPath = join(folder, 'heights.webp')
await writeFile(outputPath, webp)
console.log(`${width}x${height} -> ${output.width}x${output.height}, ${webp.byteLength} bytes`)
