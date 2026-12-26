// Run with Node.js 26 and ImageMagick. The samples are a formula, stored without loss.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const width = 96
const data = Uint8Array.from({ length: width * 72 }, (_, i) => {
  const x = (i % width) + 0.5,
    y = Math.floor(i / width) + 0.5
  return Math.round(127.5 + 60 * Math.sin(x / 7) + 60 * Math.cos(y / 6))
})
const args = '-size 96x72 -depth 8 gray:- -quality 100 -define jp2:number-resolutions=4 j2k:-'
const jpx = execFileSync('magick', args.split(' '), { input: data })
writeFileSync(new URL('wave.j2k', import.meta.url), jpx)
