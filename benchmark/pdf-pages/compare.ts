// node benchmark/pdf-pages/compare.ts OUT [FILE.pdf ...]
// With no files, compare the synthetic examples. FIRST and COUNT select a page range.
// PDF tools run only here. Use GS=1 for a second opinion on a disputed page.
// Poppler draws a photo up to one pixel beside its place, so a page with photos can fail here. It also
// omits a dash starting exactly at the endpoint. We agree with Ghostscript on the first point, see
// "The place of a picture" in docs/architecture/pdf-pages.md. Ghostscript draws a final dot.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import sharp from 'sharp'
import { openPdfPages } from '../../src/pdf-pages/index.ts'
import { systemFonts } from '../../src/pdf-pages/system-fonts.ts'
import { examples } from '../../tests/helpers/pdf-page.ts'

import { shadings, tiles, transparency } from '../../tests/helpers/pdf-paint.ts'

sharp.concurrency(1)
sharp.cache(false)
const [dir, ...files] = process.argv.slice(2)
if (!dir) throw Error('Choose an output directory.')
mkdirSync(dir, { recursive: true })
const fixtures = process.env.PAINT === '1' ? { ...transparency, ...shadings, ...tiles } : examples
if (!files.length)
  for (const [name, bytes] of Object.entries(fixtures)) {
    const path = join(dir, `${name}.pdf`)
    writeFileSync(path, bytes)
    files.push(path)
  }
const width = 1200
const worst: { label: string; score: number; tiles: Buffer[] }[] = []
const gs = process.env.GS === '1'
function ink(data: Buffer, x: number, y: number, right: number, bottom: number) {
  for (let j = y; j < bottom; j++)
    for (let p = 3 * (j * width + x); p < 3 * (j * width + right); p++)
      if (Number(data[p]) < 215) return true
  return false
}
function words(path: string, range: string[], a: Buffer, b: Buffer, h: number, scale: number) {
  const xml = execFileSync('pdftotext', ['-cropbox', ...range, '-bbox', path, '-'], {
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 8 << 20,
  })
  // Word coordinates follow rotation. The XML page dimensions precede it.
  let missing = 0,
    total = 0
  for (const match of xml.matchAll(
    /<word xMin="([^"]+)" yMin="([^"]+)" xMax="([^"]+)" yMax="([^"]+)"/g,
  )) {
    const x = Math.max(0, Math.floor(Number(match[1]) * scale)),
      y = Math.max(0, Math.floor(Number(match[2]) * scale))
    const r = Math.min(width, Math.ceil(Number(match[3]) * scale)),
      t = Math.min(h, Math.ceil(Number(match[4]) * scale))
    if (ink(b, x, y, r, t)) {
      total++
      if (!ink(a, x, y, r, t)) missing++
    }
  }
  return { total, missing }
}
// For placement checks only. SUBSTITUTES asks Poppler which files it used.
function substitutes(path: string) {
  const fonts: Record<string, Uint8Array> = {}
  const rows = execFileSync('pdffonts', ['-subst', path], { encoding: 'utf8', timeout: 10000 })
  for (const row of rows.split('\n')) {
    const match =
      /^(.+?)\s+(?:\d+\s+\d+|\[none\])\s+.+?\s+(\/usr\/share\/fonts\/[\w./-]+\.(?:ttf|otf))$/iu.exec(
        row,
      )
    if (match?.[1] && match[2] && !match[2].includes('..') && !Object.hasOwn(fonts, match[1]))
      Object.defineProperty(fonts, match[1], { value: readFileSync(match[2]), enumerable: true })
  }
  return fonts
}

// SYSTEM_FONTS=1 uses local discovery. A directory puts those fonts first.
const system = process.env.SYSTEM_FONTS
const fonts = system && systemFonts(system === '1' ? undefined : system)
let passed = 0,
  tested = 0
console.log('page\t% over 48\tmax block\tmissing/ink\tresult\tnotes')
for (const path of files) {
  const label = basename(path)
  try {
    const doc = await openPdfPages(
      readFileSync(path),
      fonts ? { fonts } : process.env.SUBSTITUTES ? { fonts: substitutes(path) } : {},
    )
    const first = Number(process.env.FIRST ?? 1)
    for (const page of doc.pages.slice(
      first - 1,
      first - 1 + Number(process.env.COUNT ?? doc.pages.length),
    )) {
      const id = `${label}#${page.page}`
      tested++
      try {
        // Keep a boundary at an integer on that pixel even when PDF decimal parsing rounds down.
        const dpi = ((72 * width) / page.width) * (1 + 1e-10)
        const range = ['-f', String(page.page), '-l', String(page.page)]
        if ((page.height * width) / page.width > 6000) throw Error('Too tall for comparison')
        const ppm = gs
          ? execFileSync(
              'gs',
              [
                '-q',
                '-dSAFER',
                '-dBATCH',
                '-sBandListStorage=memory',
                '-dMaxBitmap=64000000',
                '-dNOPAUSE',
                '-sDEVICE=ppmraw',
                '-dUseCropBox',
                '-dGraphicsAlphaBits=4',
                `-dFirstPage=${page.page}`,
                `-dLastPage=${page.page}`,
                `-r${dpi}`,
                '-sOutputFile=-',
                path,
              ],
              { maxBuffer: 32 << 20, timeout: 15000 },
            )
          : execFileSync(
              'pdftoppm',
              ['-cropbox', ...range, '-singlefile', '-W', String(width), '-r', String(dpi), path],
              { maxBuffer: 32 << 20, timeout: 15000 },
            )
        const head = /^P6\s+(?:#.*\n)?(\d+)\s+(\d+)\s+255\s/.exec(ppm.toString('ascii', 0, 200))
        if (!head || Number(head[1]) !== width)
          throw Error(`Check reference dimensions ${head?.[0]}`)
        const height = Number(head[2])
        const raw = { width, height, channels: 3 as const }
        const b = ppm.subarray(head[0].length)
        const result = await doc.draw(page.page, { width })
        if (Math.abs(result.height - height) > 1)
          throw Error(`Height ${result.height} vs ${height}`)
        const a = Buffer.alloc(width * height * 3, 255)
        for await (const band of result.dataset.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
        })) {
          const pos = band.y * width * 3
          if (pos < a.length) a.set(band.data.subarray(0, a.length - pos), pos)
          band.release?.()
        }
        const { missing, total } = words(path, range, a, b, height, width / page.width)
        const blur = (data: Buffer) => sharp(data, { raw }).blur(1).raw().toBuffer()
        const u = await blur(a),
          v = await blur(b)
        const diff = Buffer.alloc(a.length)
        let max = 0,
          bad = 0
        // Test every 16 by 16 window, including those between tile boundaries.
        const ring = new Uint8Array(width * 16),
          sums = new Uint16Array(width)
        for (let y = 0, p = 0; y < height; y++) {
          let sum = 0
          for (let x = 0; x < width; x++) {
            let delta = 0
            for (let c = 0; c < 3; c++, p++) {
              const d = Math.abs(Number(u[p]) - Number(v[p]))
              diff[p] = Math.min(255, 4 * d)
              delta = Math.max(d, delta)
            }
            if (delta > 48) bad++
            const i = (y % 16) * width + x
            sums[x] = Number(sums[x]) + delta - Number(ring[i])
            ring[i] = delta
            sum += Number(sums[x]) - (x < 16 ? 0 : Number(sums[x - 16]))
            if (x >= 15 && y >= Math.min(height, 16) - 1)
              max = Math.max(max, sum / (16 * Math.min(height, 16)))
          }
        }
        const percent = (100 * bad) / (width * height)
        const ok = max <= 40 && percent <= 0.5 && !missing
        if (ok) passed++
        console.log(
          [
            id,
            percent.toFixed(4),
            max.toFixed(2),
            `${missing}/${total}`,
            ok ? 'PASS' : 'FAIL',
            process.env.NOTES
              ? JSON.stringify(result.notes)
              : result.notes.map((n) => n.kind).join(', '),
          ].join('\t'),
        )
        const score = percent + max / 80
        if (worst.length < 4 || score > (worst.at(-1)?.score ?? 0)) {
          const tiles: Buffer[] = []
          for (const data of [a, b, diff])
            tiles.push(
              await sharp(data, { raw })
                .resize(384, 432, { fit: 'contain', background: '#ddd' })
                .png()
                .toBuffer(),
            )
          worst.push({ label: id, score, tiles })
          worst.sort((a, b) => b.score - a.score)
          worst.length = Math.min(4, worst.length)
        }
      } catch (error) {
        console.log(id, 'ERROR', String(error).slice(0, 220))
      }
    }
    doc.close()
  } catch (error) {
    console.log(label, 'OPEN ERROR', String(error).slice(0, 220))
  }
}
console.log(
  `${passed}/${tested} passed. Sheet in order with ours, ${gs ? 'Ghostscript' : 'Poppler'}, absolute difference times four.`,
  worst.map((row) => row.label),
)
if (worst.length)
  await sharp({
    create: { width: 1152, height: 436 * worst.length, channels: 3, background: '#555' },
  })
    .composite(
      worst.flatMap((row, i) =>
        row.tiles.map((input, k) => ({ input, top: i * 436, left: k * 384 })),
      ),
    )
    .png()
    .toFile(join(dir, 'sheet.png'))
