// Run with Node.js 26 and ImageMagick. Both JPEGs hold the same synthetic inks.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const data = Buffer.alloc(129 * 137 * 3)
let seed = 73
for (let i = 0; i < data.length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  data[i] = seed >>> 24
}
for (const mode of ['none', 'plane']) {
  const jpeg = execFileSync(
    'magick',
    [
      '-size',
      '129x137',
      '-depth',
      '8',
      'rgb:-',
      '-colorspace',
      'CMYK',
      '-sampling-factor',
      '2x2,1x1,1x1,2x2',
      '-interlace',
      mode,
      '-quality',
      '83',
      'jpeg:-',
    ],
    { input: data },
  )
  writeFileSync(new URL(`ycck-${mode}.jpg`, import.meta.url), jpeg)
}
