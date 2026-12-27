// Run with node scripts/lamp-samples.ts to make the result, the pictures and the printed answers of
// /guides/one-table-from-many-reports/ and /guides/read-scanned-pdf/ again. It needs Tesseract.
// Add --draw to draw the sample reports first. That needs Chrome and the Lato fonts. See
// demo-data/app/SOURCES.md for credits.
import { spawnSync } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'
import sharp from 'sharp'
import { convert } from '../src/index.ts'
import { openPdfPages } from '../src/pdf-pages/node.ts'
import { commands, folder, type Printed, printedFile, replaceReport } from './lamp-run.ts'

const reports = `${folder}/reports`

interface Lamp {
  readonly number: number
  readonly lab: 'north' | 'south'
  readonly power: string
  readonly temperature?: string
  /** A person drew a line through the power and wrote another number beside it. */
  readonly corrected?: true
}
/** Invented numbers. Each report shows one thing that happens in a real folder. */
const lamps: readonly Lamp[] = [
  { number: 101, lab: 'north', power: '11.2 W', temperature: '48 °C' },
  { number: 102, lab: 'north', power: '12.6 W', temperature: '52 °C' },
  { number: 103, lab: 'south', power: '9400 mW', temperature: '47 °C' },
  { number: 104, lab: 'north', power: '11.8 W', temperature: '51 °C', corrected: true },
  { number: 105, lab: 'south', power: '10.7 W' },
  { number: 106, lab: 'north', power: '11.5', temperature: '49 °C' },
  { number: 107, lab: 'north', power: '10.9 W', temperature: '50 °C' },
  { number: 108, lab: 'south', power: '11.6 W', temperature: '54 °C' },
]

/** A line through the number and "12.3", as a pen would leave them. */
const pen = `<svg class="pen" viewBox="0 0 120 30" width="120" height="30" fill="none" stroke="#1f3fae" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
  <path d="M1 17C10 14 24 15 40 11"/>
  <path d="M56 10l4-4-1 18M66 10c2-6 10-5 9 1-1 5-7 8-10 12 4-1 7 1 11 0M81 22.5v1M88 7c5-3 10 0 8 4-1 2-4 3-6 3 5-1 8 2 7 6-2 5-9 5-11 1"/></svg>`

function report({ number, lab, power, temperature, corrected }: Lamp) {
  const north = lab === 'north'
  const rows = north
    ? [
        ['Power at full load', power],
        ['Power in standby', '0.3 W'],
        ['Surface temperature after 2 h', temperature],
        ['Light at 50 cm', '820 lx'],
      ]
    : [
        ['Standby', '280 mW'],
        ['Full load', power],
        ['Warmest surface', temperature],
        ['Light, 50 cm', '790 lx'],
      ]
  const name = north ? 'Test lab North' : 'Test lab South'
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Desk lamp L-${number}</title>
<style>
  @page { size: A5; margin: 0 } * { box-sizing: border-box; margin: 0 }
  body { font: 10.5pt/1.5 Lato; color: #1b2138; padding: ${north ? '17mm 16mm' : '20mm 18mm'} }
  h1 { font-size: 19pt; font-weight: 400; line-height: 1.2 } .by { color: #59617c; margin: 4px 0 20px }
  h2 { font-size: 12pt; font-weight: 400; margin: 18px 0 6px }
  table { width: 100%; border-collapse: collapse; margin-top: 8px } th { font-weight: 400 }
  th, td { padding: 6px 9px; text-align: left; border-bottom: 1px solid #b9c0d6 } td { position: relative; width: 45% }
  thead th { background: ${north ? '#e6e9f6' : '#e3f0ea'}; border-bottom: 1.6px solid #1b2138 }
  .pen { position: absolute; left: 6px; top: 1px }
  footer { position: absolute; left: 16mm; right: 16mm; bottom: 10mm; color: #59617c; font-size: 8.5pt }
</style>
<h1>${north ? `Desk lamp L-${number}` : `Test of desk lamp L-${number}`}</h1>
<p class="by">${name}. All names and numbers are invented.</p>
<p>${north ? 'The lamp ran at full brightness for two hours. A meter at the wall socket gave the power.' : 'One lamp from the box ran for two hours. A meter at the wall socket gave the power.'}</p>
<h2>Results</h2>
<table><thead><tr><th>${north ? 'Test' : 'Item'}</th><th>${north ? 'Measured value' : 'Reading'}</th></tr></thead><tbody>${rows
    .flatMap(([row, value]) =>
      value === undefined
        ? []
        : [`<tr><td>${row}</td><td>${value}${corrected && value === power ? pen : ''}</td></tr>`],
    )
    .join('')}</tbody></table>
<h2>Remarks</h2>
<p>${north ? 'The arm holds its place. The switch works.' : `The foot is stable.${temperature === undefined ? ' The probe for the surface was not available.' : ''}`}</p>
<footer>PureJsImage sample report</footer></html>`
}

/** The page as a scanner gives it: one gray picture without words, a little turned. */
async function scanned(file: Uint8Array) {
  const paper = await openPdfPages(file)
  const [size] = paper.pages
  if (!size) throw new Error('The report has no page')
  const drawn = await paper.draw(1, { width: Math.round((size.width * 200) / 72) })
  const { bytes, width, height } = await convert(drawn, { format: 'png' })
  paper.close()
  const turned = await sharp(bytes).rotate(0.5, { background: '#fff' }).png().toBuffer()
  const jpeg = await sharp(turned)
    .extract({ left: 6, top: 6, width, height })
    .grayscale()
    .blur(0.6)
    .linear(0.78, 38)
    .toColourspace('b-w')
    .jpeg({ quality: 45 })
    .toBuffer()
  return { jpeg, width, height, size }
}
/** A PDF with this JPEG on its only page. */
function pdfOf({ jpeg, width, height, size }: Awaited<ReturnType<typeof scanned>>) {
  const page = `q ${size.width} 0 0 ${size.height} 0 0 cm /X Do Q`
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${size.width} ${size.height}]/Contents 4 0 R/Resources<</XObject<</X 5 0 R>>>>>>`,
    `<</Length ${page.length}>>stream\n${page}\nendstream`,
    `<</Type/XObject/Subtype/Image/Width ${width}/Height ${height}/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/DCTDecode/Length ${jpeg.length}>>stream\n${jpeg.toString('latin1')}\nendstream`,
  ]
  let text = '%PDF-1.4\n'
  const places = objects.map((object, i) => {
    const at = text.length
    text += `${i + 1} 0 obj\n${object}\nendobj\n`
    return `${String(at).padStart(10, '0')} 00000 n \n`
  })
  const start = text.length
  text += `xref\n0 6\n0000000000 65535 f \n${places.join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${start}\n%%EOF\n`
  return Buffer.from(text, 'latin1')
}

async function draw() {
  await mkdir(reports, { recursive: true })
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true })
  try {
    const page = await browser.newPage()
    for (const lamp of lamps) {
      await page.setContent(report(lamp))
      await page.evaluate(() => document.fonts.ready)
      const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: false })
      const path = `${reports}/lamp-${lamp.number}.pdf`
      // The download of 107 stopped, and 108 is a scan.
      if (lamp.number === 107) await writeFile(path, pdf.subarray(0, 2000))
      else if (lamp.number === 108) await writeFile(path, pdfOf(await scanned(pdf)))
      else await writeFile(path, pdf)
    }
  } finally {
    await browser.close()
  }
}

/** Run the commands of the guides in a folder of their own, as a reader does. */
async function run() {
  const work = await mkdtemp(join(tmpdir(), 'lamps-'))
  try {
    await cp(folder, work, { recursive: true })
    for (const old of ['result', 'full-load.png', 'full-load.json'])
      await rm(join(work, old), { recursive: true, force: true })
    const cli = resolve('src/analysis/measurements/cli.ts')
    const printed = (name: keyof typeof commands) => {
      const args = (commands[name].match(/'[^']*'|\S+/gu) ?? []).map((word) =>
        word.replaceAll("'", ''),
      )
      const { stdout, stderr } = spawnSync(process.execPath, [cli, ...args], {
        cwd: work,
        encoding: 'utf8',
      })
      if (!stdout) throw new Error(`${commands[name]} printed nothing. ${stderr}`)
      return stdout.trimEnd()
    }
    const first = {
      evidence: printed('evidence'),
      scan: printed('scan'),
      text: printed('text'),
    }
    // The site shows what a person opens. The rest is for the next run.
    await rm(`${folder}/result`, { recursive: true, force: true })
    for (const name of ['table.csv', 'report.html', 'citations', 'pictures'])
      await cp(join(work, 'result', name), `${folder}/result/${name}`, { recursive: true })
    for (const name of ['full-load.png', 'full-load.json'])
      await copyFile(join(work, name), `${folder}/${name}`)
    await replaceReport(work)
    const answers: Printed = { ...first, check: printed('check') }
    await writeFile(printedFile, `${JSON.stringify(answers, null, 2)}\n`)
  } finally {
    await rm(work, { recursive: true })
  }
}

if (process.argv.includes('--draw')) await draw()
await run()
