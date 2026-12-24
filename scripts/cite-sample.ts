// Run with node scripts/cite-sample.ts to make the samples of /cite/ again. It needs Chrome and the
// Lato fonts (fonts-lato on Debian and Ubuntu). See demo-data/app/SOURCES.md for credits.
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { cite } from '../src/cite/node.ts'

const folder = 'docs-astro/public/demo-data/app/cite'
await mkdir(folder, { recursive: true })

/** Invented numbers. 23.4 W stands in two rows, so a question must say which one it means. */
const fans = (corrected: boolean) =>
  [
    [
      'Fan A, 25 cm',
      ['Low', 8.1, 31.5, 12.6],
      ['Medium', 11.4, 38.2, 17.9],
      ['High', 15.2, 44.7, corrected ? 24.1 : 23.4],
    ],
    [
      'Fan B, 30 cm',
      ['Low', 9.0, 33.1, 14.2],
      ['Medium', 13.6, 41.0, 23.4],
      ['High', 18.3, 48.9, 31.7],
    ],
  ] as const

const setup = `<svg viewBox="0 0 520 210" width="520" height="210">
  <path d="M10 190H510" stroke="#1b2138" stroke-width="2"/>
  <circle cx="92" cy="92" r="56" fill="#eef0fa" stroke="#1b2138" stroke-width="2"/>
  <path d="M92 92c-8-26 4-44 18-46 10 16 2 36-18 46zm0 0c26-6 44 6 44 22-18 8-38-2-44-22zm0 0c-18 20-40 24-52 12 4-18 26-28 52-12z" fill="#5942d9"/>
  <path d="M92 148v42M66 190h52" stroke="#1b2138" stroke-width="5"/>
  <path d="M404 96v94M386 190h36" stroke="#1b2138" stroke-width="4"/>
  <rect x="380" y="84" width="48" height="16" rx="8" fill="#1b2138"/>
  <path d="M156 92h214M156 86v12M370 86v12" stroke="#b3261e" stroke-width="2"/>
  <text x="263" y="80" text-anchor="middle">1.0 m</text>
  <text x="404" y="70" text-anchor="middle">Microphone</text>
  <text x="92" y="24" text-anchor="middle">Fan</text>
</svg>`

const report = (corrected: boolean) => `<!doctype html><html lang="en"><meta charset="utf-8">
<title>Two desk fans at three speeds</title>
<style>
  @page { size: letter; margin: 0 } * { box-sizing: border-box; margin: 0 }
  body { font: 10.5pt/1.5 Lato; color: #1b2138 }
  section { position: relative; width: 8.5in; height: 11in; padding: .85in; break-after: page } section:last-child { break-after: auto }
  h1 { font-size: 23pt; line-height: 1.2 } h2 { font-size: 13.5pt; margin: 22px 0 7px } .by { color: #59617c; margin: 6px 0 22px }
  p + p { margin-top: 9px } figure { margin: 16px 0 } svg { display: block; margin: 0 auto 6px } svg text { font: 13px Lato; fill: #1b2138 }
  figcaption, .note { font-size: 9pt; color: #59617c }
  table { width: 100%; border-collapse: collapse; margin: 10px 0 12px } th, td { padding: 6px 10px; text-align: right; border-bottom: 1px solid #d5d9e8 }
  thead th { border-bottom: 1.6px solid #1b2138; font-size: 9.6pt } :is(th, td):first-child { text-align: left } tbody th { font-size: 10.5pt }
  footer { position: absolute; left: .85in; right: .85in; bottom: .45in; display: flex; justify-content: space-between; color: #59617c; font-size: 8.8pt }
</style>
<section>
  <h1>Two desk fans at three speeds</h1>
  <p class="by">Sample report, revision ${corrected ? 2 : 1}. All numbers are invented.</p>
  <h2 style="margin-top:0">Question</h2>
  <p>How much air do two desk fans move, how loud are they, and how much power do they use? Both fans ran at each speed for ten minutes before the test.</p>
  <h2>Set-up</h2>
  <p>A microphone stood one meter in front of the fan, at the height of its axis. A meter at the wall socket gave the power.</p>
  <figure>${setup}<figcaption><b>Figure 1.</b> The fan and the microphone.</figcaption></figure>
  <h2>Short answer</h2>
  <p>Fan B moves more air at each speed and is louder. At its highest speed it uses 31.7&nbsp;W. Table 1 on the next page has all values.</p>
  ${corrected ? '<h2>Changes</h2><p>Revision 2 corrects the power of fan A at its high speed.</p>' : ''}
  <footer><span>PureJsImage sample report</span><span>Page 1 of 2</span></footer>
</section>
<section>
  <h2 style="margin-top:0">Results</h2>
  <p><b>Table 1.</b> Air flow, noise and power of both fans.</p>
  <table><thead><tr><th>Speed</th><th>Air flow (m³/min)</th><th>Noise (dB)</th><th>Power (W)</th></tr></thead>
    <tbody>${fans(corrected)
      .map(
        ([name, ...rows]) =>
          `<tr><th colspan="4">${name}</th></tr>${rows
            .map(
              ([speed, ...values]) =>
                `<tr><td>${speed}</td>${values.map((v) => `<td>${v.toFixed(1)}</td>`).join('')}</tr>`,
            )
            .join('')}`,
      )
      .join('')}</tbody></table>
  <p class="note">Noise is the mean of one minute. Power is measured at 230 V.</p>
  <h2>What the numbers say</h2>
  <p>Fan B at medium speed uses as much power as fan A at high speed${corrected ? ' did in the first revision' : ''}, and it is quieter. Someone who works next to a fan can take the larger one and leave it at medium.</p>
  <h2>Limits of this test</h2>
  <p>One fan of each kind was measured. Another copy of the same fan can differ. A room with hard walls sounds louder than the one of this test.</p>
  <footer><span>PureJsImage sample report</span><span>Page 2 of 2</span></footer>
</section></html>`

const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true })
try {
  const page = await browser.newPage()
  for (const corrected of [false, true]) {
    await page.setContent(report(corrected))
    await page.evaluate(() => document.fonts.ready)
    await writeFile(
      `${folder}/fans-${corrected ? 2 : 1}.pdf`,
      await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: false }),
    )
  }
} finally {
  await browser.close()
}

const answer = await cite(`${folder}/fans-1.pdf`, { find: '23.4', near: 'fan A high power' })
const [citation] = answer.citations
if (answer.found !== 'yes' || !citation || citation.notes.length)
  throw new Error(`The sample has no clear answer: ${JSON.stringify(answer, null, 1)}`)
await writeFile(`${folder}/fans-citation.json`, `${JSON.stringify(citation, null, 2)}\n`)
