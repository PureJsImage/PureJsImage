// Run with node scripts/pdf-sample.ts to make the sample of /pdf/ again. It needs Chrome and the
// Lato fonts (fonts-lato on Debian and Ubuntu). See demo-data/app/SOURCES.md for credits.
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { convert, openImage } from '../src/index.ts'
import { openPdfPages } from '../src/pdf-pages/node.ts'

const folder = 'docs-astro/public/demo-data/app/pdf'
const galaxy = 'docs-astro/public/assets/readme/hubble-galaxy.jpg'
await mkdir(folder, { recursive: true })

const rows: { quality: number; kB: number; difference: number }[] = []
for (const quality of [90, 80, 70, 60, 50, 40, 30, 20]) {
  const { bytes } = await convert(galaxy, { format: 'jpeg', quality })
  const [whole] = (await openImage(bytes).compare({ with: galaxy }).table()).rows()
  if (typeof whole?.ciede2000 !== 'number') throw new Error('No color difference was measured.')
  rows.push({ quality, kB: bytes.length / 1000, difference: whole.ciede2000 })
}
const at = (quality: number) => {
  const row = rows.find((r) => r.quality === quality)
  if (!row) throw new Error(`Quality ${quality} was not measured.`)
  return row
}
const kB = (quality: number) => `${at(quality).kB.toFixed(1)}&nbsp;kB`
const {
  bytes: figure,
  width,
  height,
} = await convert(galaxy, {
  width: 520,
  format: 'jpeg',
  quality: 72,
})

/** File size against quality, as lines and circles. */
function chart() {
  const left = 52
  const bottom = 206
  const most = Math.ceil(Math.max(...rows.map((r) => r.kB)) / 20) * 20
  const x = (quality: number) => left + ((quality - 20) / 70) * 410 + 14
  const y = (size: number) => bottom - (size / most) * 180
  const points = rows.map((r) => `${x(r.quality)},${y(r.kB).toFixed(1)}`)
  const lines = Array.from({ length: most / 20 + 1 }, (_, i) => i * 20)
  return `<svg viewBox="0 0 500 250" width="500" height="250">
    ${lines.map((v) => `<path d="M${left} ${y(v)}H490" stroke="#d5d9e8"/><text x="${left - 9}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')}
    <path d="M${points[0]} ${points.join(' ')} ${x(20)},${bottom} ${x(90)},${bottom}z" fill="#6249df" fill-opacity=".13"/>
    <path d="M${points.join('L')}" fill="none" stroke="#6249df" stroke-width="2.6" stroke-linejoin="round"/>
    ${rows.map((r) => `<circle cx="${x(r.quality)}" cy="${y(r.kB).toFixed(1)}" r="4.2" fill="#fff" stroke="#6249df" stroke-width="2.4"/><text x="${x(r.quality)}" y="${bottom + 18}" text-anchor="middle">${r.quality}</text>`).join('')}
    <text x="${left - 9}" y="12" text-anchor="end">kB</text><text x="${(left + 490) / 2}" y="${bottom + 38}" text-anchor="middle">JPEG quality</text></svg>`
}

const html = `<!doctype html><html lang="en"><title>How small can a JPEG get?</title><style>
  @page { size: letter; margin: 0 }
  * { box-sizing: border-box; margin: 0 }
  body { font: 10.6pt/1.5 Lato; color: #1b2138 }
  section { width: 8.5in; height: 11in; padding: .8in .85in; position: relative; break-after: page }
  section:last-child { break-after: auto }
  h1 { font-size: 27pt; line-height: 1.15; letter-spacing: -.02em } h2 { font-size: 13.5pt; margin: 20px 0 6px }
  .by { color: #59617c; margin: 8px 0 20px; font-size: 11.5pt }
  figure { margin: 0 0 18px } figure img { width: 100%; height: auto; display: block }
  figcaption { font-size: 8.8pt; color: #59617c; margin-top: 8px }
  .columns { columns: 2; column-gap: 30px } .columns h2:first-child { margin-top: 0 } p + p { margin-top: 9px }
  table { width: 100%; border-collapse: collapse; margin: 10px 0 24px } th, td { padding: 6px 10px; text-align: right; border-bottom: 1px solid #d5d9e8 }
  th { border-bottom: 1.6px solid #1b2138; font-size: 9.4pt } :is(th, td):first-child { text-align: left }
  svg { display: block; margin: 12px auto 4px } svg text { font: 11px Lato; fill: #59617c }
  footer { position: absolute; left: .85in; right: .85in; bottom: .45in; display: flex; justify-content: space-between; color: #59617c; font-size: 8.8pt }
</style>
<section>
  <h1>How small can a JPEG get?</h1>
  <p class="by">A test with one photograph of the Whirlpool Galaxy</p>
  <figure><img src="data:image/jpeg;base64,${Buffer.from(figure).toString('base64')}" width="${width}" height="${height}">
    <figcaption><b>Figure 1.</b> The test picture, 696 by 472 pixels, shown here at ${width} by ${height}. Credit: NASA, ESA, S. Beckwith (STScI) and the Hubble Heritage Team (STScI/AURA). CC BY 4.0.</figcaption></figure>
  <div class="columns">
    <h2>Question</h2>
    <p>A JPEG encoder has a quality setting. A lower value gives a smaller file and changes more pixels. This report asks how much space one photograph needs at eight settings, and how far the colors move.</p>
    <h2>Method</h2>
    <p>PureJsImage saved the photograph at eight quality values. Table 1 lists them. Each copy started from the same file. The width and height stayed the same.</p>
    <p>Each copy was then compared with the original. CIEDE2000 gives the color difference of two pixels. A difference below 1 is hard to see. The table on page 2 has the mean of all pixels.</p>
    <h2>Short answer</h2>
    <p>Quality 70 needs ${kB(70)}. Quality 30 needs ${kB(30)}, with a mean color difference of ${at(30).difference.toFixed(2)}.</p>
  </div>
  <footer><span>PureJsImage sample report</span><span>Page 1 of 2</span></footer>
</section>
<section>
  <h2 style="margin-top:0">Results</h2>
  <p><b>Table 1.</b> File size and mean color difference for each quality setting.</p>
  <table><tr><th>Quality</th><th>File size (kB)</th><th>Bits per pixel</th><th>Mean CIEDE2000</th></tr>
    ${rows.map((r) => `<tr><td>${r.quality}</td><td>${r.kB.toFixed(1)}</td><td>${((r.kB * 8000) / (696 * 472)).toFixed(2)}</td><td>${r.difference.toFixed(2)}</td></tr>`).join('')}</table>
  <figure>${chart()}<figcaption><b>Figure 2.</b> File size against quality. The curve gets steep above quality 80.</figcaption></figure>
  <div class="columns">
    <h2>What the numbers say</h2>
    <p>Going from quality 90 to quality 80 saves ${(at(90).kB - at(80).kB).toFixed(1)}&nbsp;kB. Going from quality 40 to quality 30 saves only ${(at(40).kB - at(30).kB).toFixed(1)}&nbsp;kB.</p>
    <h2>Limits of this test</h2>
    <p>One picture cannot stand for all pictures. A screenshot with text shows damage much sooner than a galaxy. A mean can also hide a small spot with a large error, so look at the copy before you use it.</p>
  </div>
  <footer><span>PureJsImage sample report</span><span>Page 2 of 2</span></footer>
</section></html>`

const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true })
try {
  const page = await browser.newPage()
  await page.setContent(html)
  await page.evaluate(() => document.fonts.ready)
  await writeFile(
    `${folder}/sample.pdf`,
    await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: false }),
  )
} finally {
  await browser.close()
}

// The small pictures on the button of the sample.
const paper = await openPdfPages(`${folder}/sample.pdf`)
for (const { page } of paper.pages) {
  const drawn = await paper.draw(page, { width: 612 })
  if (drawn.notes.length) throw new Error(`Page ${page} has notes: ${JSON.stringify(drawn.notes)}`)
  const { bytes } = await convert(drawn, { width: 176, format: 'webp', quality: 80 })
  await writeFile(`${folder}/page-${page}.webp`, bytes)
}
// The table in /blog/purejsimage-0-30/.
const table = await paper.draw(2, {
  width: 1600,
  region: { x: 130, y: 120, width: 1340, height: 700 },
})
await writeFile(
  `${folder}/table.webp`,
  (await convert(table, { format: 'webp', quality: 84 })).bytes,
)
paper.close()
