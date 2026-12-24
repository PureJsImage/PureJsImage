// Run with node scripts/harbor-samples.ts. All pictures are original artwork.
import { writeFile } from 'node:fs/promises'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'

const library = createNodeImageLibrary([pngCodec, jpegCodec])
async function harbor(name: string, scale: number, after: boolean) {
  const width = 640 * scale
  const height = 400 * scale
  const pixels = new Uint8Array(width * height * 3)
  let seed = 19
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed * n) / 2 ** 32)
  }
  function rect(x: number, y: number, w: number, h: number, color: number) {
    const right = Math.min(width, (x + w) * scale)
    for (let j = y * scale; j < (y + h) * scale; j++)
      for (let i = Math.max(0, x * scale); i < right; i++) {
        const k = 3 * (j * width + i)
        pixels[k] = color >> 16
        pixels[k + 1] = color >> 8
        pixels[k + 2] = color
      }
  }
  const night = 0x192044,
    gold = 0xffd588,
    white = 0xfff6d0
  const sky = [0x453d88, 0x604ea0, 0x805aaa, 0xa469ac, 0xcf78a0, 0xeb8892, 0xffa083, 0xffbd84]
  for (const [i, color] of sky.entries()) rect(0, i * 34, 640, 34, color)
  for (let i = 0; i < 85; i++) rect(random(640), random(120), 2, 2, white)
  for (let j = -60; j <= 60; j++) {
    const r = Math.round(Math.sqrt(3600 - j * j))
    if (j < 8 || j % 9 > 1) rect(480 - r, 168 + j, r * 2, 1, white)
  }
  for (let i = 0; i < 36; i++) rect(random(640), 80 + random(120), 24 + random(76), 3, 0xffb19b)
  for (let x = 0; x < 640; x += 12) rect(x, 155 + random(90), 16, 117, 0x754e8c)
  for (let x = 0; x < 640; ) {
    const w = 28 + random(32)
    const y = x === 0 ? 144 : 126 + random(105)
    rect(x, y, w, 272 - y, night)
    rect(x, y, 8, 272 - y, 0x343469)
    rect(x + 8, y - 8, w - 18, 8, night)
    for (let j = y + 8; j < 264; j += 10)
      for (let i = x + 11; i < x + w - 4; i += 8) rect(i, j, 4, 6, random(3) ? 0x484581 : gold)
    x += w + 2
  }
  rect(0, 272, 640, 128, 0x333372)
  for (let i = 0; i < 340; i++)
    rect(random(640), 272 + random(124), random(54), 3, random(2) ? 0x685297 : night)
  for (let i = 0; i < 42; i++) rect(420 + random(88), 272 + random(86), random(47), 3, 0xff9789)
  rect(276, 135, 88, 137, night)
  rect(288, 120, 64, 152, 0x343469)
  rect(316, 58, 8, 62, night)
  rect(318, 54, 4, 8, white)
  for (let y = 134; y < 265; y += 16) rect(296, y, 48, 7, gold)
  rect(280, 184, 80, 32, night)
  // Fine lettering in the center of the large print.
  const digits = [0b111001010010010, 0b001011101111001, 0b111001111100111]
  for (const [i, digit] of digits.entries())
    for (let k = 0; k < 15; k++)
      if (digit & (1 << (14 - k))) rect(314 + i * 4 + (k % 3), 198 + Math.floor(k / 3), 1, 1, white)
  if (after) {
    rect(305, 43, 30, 30, 0xff4774)
    rect(314, 52, 12, 12, white)
    rect(100, 325, 84, 16, 0xff6482)
    rect(125, 308, 34, 17, white)
    rect(532, 215, 40, 44, gold)
  }
  const bytes = await library.fromRaw(pixels, { width, height, format: 'rgb8' }).png().toBuffer()
  await writeFile(`docs-astro/public/demo-data/app/${name}.png`, bytes)
}
await harbor('harbor', 4, false)
await harbor('before', 1, false)
await harbor('after', 1, true)
const folder = 'docs-astro/public/demo-data/app'
const edited = await library.open(`${folder}/after.png`)
const jpeg = await edited.resize({ width: 384 }).jpeg({ quality: 60 }).toBuffer()
await writeFile(`${folder}/after-small.jpg`, jpeg)
