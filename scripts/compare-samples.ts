// Run with node scripts/compare-samples.ts to make the sheets and numbers of /compare/ again.
// Add --draw to draw the screenshots and the maps first. That needs Chrome, and its fonts can change
// the numbers. See demo-data/app/SOURCES.md for credits.
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { convert, openImage } from '../src/index.ts'

const site = 'docs-astro/public'
const place = '/demo-data/app/changes'
const folder = site + place
const galaxy = '/assets/readme/hubble-galaxy.jpg'

/** A page of settings. The later version has another price, a switch that is off and a gray button. */
function settings(after: boolean) {
  const row = (name: string, note: string, on: boolean) =>
    `<div class="row"><div><b>${name}</b><p>${note}</p></div><i class="${on ? 'on' : ''}"></i></div>`
  return `<style>
    * { box-sizing: border-box; margin: 0 }
    body { width: 800px; height: 520px; display: grid; grid-template-columns: 178px 1fr; font: 15px/1.45 sans-serif; color: #1b2440; background: #f3f5fb }
    nav { background: #1f2747; color: #b9c2e4; padding: 24px 16px }
    nav b { color: #fff; font-size: 18px; display: block; margin: 0 0 22px 10px }
    nav p { padding: 8px 10px; border-radius: 7px } nav .here { background: #3a4680; color: #fff }
    main { padding: 26px 32px } h1 { font-size: 25px; margin-bottom: 16px }
    section { background: #fff; border: 1px solid #dbe0f0; border-radius: 11px; padding: 6px 20px; margin-bottom: 18px }
    .row { display: flex; justify-content: space-between; align-items: center; padding: 13px 0 }
    .row + .row { border-top: 1px solid #e6e9f5 } .row p { color: #5d6785; font-size: 13.5px } strong { font-size: 23px }
    i { width: 46px; height: 26px; border-radius: 13px; background: #b8bfd4; position: relative }
    i::after { content: ''; position: absolute; left: 3px; top: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff }
    i.on { background: #1a9c6c } i.on::after { left: 23px }
    button { font: 600 15px sans-serif; border: 0; border-radius: 8px; padding: 11px 20px; background: #5b45dd; color: #fff }
    button.weak { background: #d3d7e6 }
  </style>
  <nav><b>Harbor</b><p>Overview</p><p>Members</p><p class="here">Billing</p><p>Security</p></nav>
  <main><h1>Billing</h1>
    <section><div class="row"><div><b>Team plan</b><p>For each member, every month</p></div><strong>${after ? '$21' : '$12'}</strong></div>
      <div class="row"><div><b>Members</b><p>Two seats are free</p></div><strong>8</strong></div></section>
    <section>${row('Email receipts', 'Send a copy to the owner', true)}${row('Low balance warning', 'One week before the card is charged', !after)}</section>
    <button class="${after ? 'weak' : ''}">Save changes</button>
  </main>`
}

/** An island with trails. The later edition has another year and a new hut, and one trail is gone. */
function map(after: boolean) {
  const ring = (x: number, y: number, size: number, turn: number) => {
    const points = Array.from({ length: 90 }, (_, i) => {
      const a = (i * Math.PI) / 45
      const r = size * (1 + 0.13 * Math.sin(3 * a + turn) + 0.06 * Math.sin(5 * a + 2 * turn))
      return `${(x + 1.45 * r * Math.cos(a)).toFixed(1)},${(y + r * Math.sin(a)).toFixed(1)}`
    })
    return `<polygon points="${points.join(' ')}"/>`
  }
  const heights = ['#dcebc0', '#cde2ae', '#d9dca4', '#e4d49c', '#e3c48e', '#d9ae7c', '#f1e6d8']
  const hut = (x: number, y: number, name: string) =>
    `<path d="M${x - 11} ${y + 9}v-10l11-10 11 10v10z" fill="#7b2d26" stroke="#fff" stroke-width="2"/><text x="${x + 17}" y="${y + 7}">${name}</text>`
  const trail = (d: string, color: string) =>
    `<path d="${d}" fill="none" stroke="${color}" stroke-width="4" stroke-dasharray="11 6"/>`
  return `<style>body { margin: 0 } text { font: 600 17px sans-serif; fill: #22314d; paint-order: stroke; stroke: #ffffffb0; stroke-width: 4px }</style>
  <svg width="900" height="620" viewBox="0 0 900 620"><rect width="900" height="620" fill="#9fcbe0"/>
  <g fill="#b2d7e7">${ring(450, 325, 262, 0.4)}</g><g fill="#f2e5b9">${ring(450, 325, 238, 0.4)}</g>
  <g stroke="#8d9a62" stroke-width="1">${heights.map((color, i) => `<g fill="${color}">${ring(450 + 9 * i, 325 - 8 * i, 226 - 31 * i, 0.4 + 0.12 * i)}</g>`).join('')}</g>
  <path d="M562 318C610 352 596 398 640 424S690 486 688 522" fill="none" stroke="#5ba4cc" stroke-width="6"/>
  <ellipse cx="318" cy="398" rx="46" ry="25" fill="#5ba4cc"/><text x="286" y="446">Mirror Lake</text>
  ${trail('M196 300C262 262 300 330 372 318S470 262 500 276', '#c0392b')}
  ${after ? '' : trail('M588 322C604 262 640 252 690 276S752 318 762 352', '#5e35b1')}
  ${trail('M372 318C396 372 440 412 520 470', '#c0392b')}
  <path d="M500 258l11 19h-22z" fill="#22314d"/><text x="516" y="262">812 m</text>
  ${hut(208, 296, 'West Hut')}${hut(520, 474, 'South Hut')}${after ? hut(410, 176, 'North Hut') : ''}
  <text x="28" y="48" style="font-size: 29px">Gull Island</text><text x="28" y="76">Trails in ${after ? '2026' : '2025'}</text>
  <path d="M28 582h150M28 575v14M103 577v10M178 575v14" stroke="#22314d" stroke-width="3"/><text x="188" y="588">2 km</text></svg>`
}

async function draw() {
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true })
  try {
    const shot = async (html: string, width: number, height: number, scale: number) => {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale })
      await page.setContent(html)
      return page.screenshot()
    }
    for (const after of [false, true]) {
      const name = after ? 'after' : 'before'
      const { bytes } = await convert(await shot(settings(after), 800, 520, 1.5), { format: 'png' })
      await writeFile(`${folder}/settings-${name}.png`, bytes)
    }
    const old = await convert(await shot(map(false), 900, 620, 1.25), { format: 'png' })
    await writeFile(`${folder}/map-2025.png`, old.bytes)
    const later = await convert(await shot(map(true), 900, 620, 1), { format: 'jpeg', quality: 80 })
    await writeFile(`${folder}/map-2026.jpg`, later.bytes)
  } finally {
    await browser.close()
  }
}

await mkdir(folder, { recursive: true })
if (process.argv.includes('--draw')) await draw()
const small = await convert(site + galaxy, { format: 'jpeg', quality: 30 })
await writeFile(`${folder}/galaxy-30.jpg`, small.bytes)

const round = (value: number | undefined, digits: number) => Number(value?.toFixed(digits))
const examples = []
for (const { id, before, after, align } of [
  { id: 'settings', before: `${place}/settings-before.png`, after: 'settings-after.png' },
  { id: 'map', before: `${place}/map-2025.png`, after: 'map-2026.jpg', align: 'auto' },
  { id: 'galaxy', before: galaxy, after: 'galaxy-30.jpg' },
] as const) {
  const changes = openImage(`${folder}/${after}`).compare({
    with: site + before,
    ...(align ? { align } : {}),
  })
  const [whole, ...places] = (await changes.table()).rows()
  const sheet = await changes.look({ sheet: true })
  const { bytes } = await convert(sheet.bytes, { format: 'webp', quality: 90 })
  await writeFile(`${folder}/${id}-sheet.webp`, bytes)
  const first = before === galaxy ? 'galaxy.jpg' : before.slice(place.length + 1)
  examples.push({
    id,
    command: `npx purejsimage compare ${first} ${after}${align ? ' --align auto' : ''} --sheet ${id}-sheet.png`,
    files: [
      { name: first, href: before },
      { name: after, href: `${place}/${after}` },
    ],
    sheet: { src: `${place}/${id}-sheet.webp`, width: sheet.width, height: sheet.height },
    different: round(whole?.different, 4),
    similarity: round(whole?.similarity, 3),
    ciede2000: round(whole?.ciede2000, 2),
    noise: whole?.noise ?? null,
    changes: places.map(({ x, y, width, height }) => ({ x, y, width, height })),
  })
}
await writeFile(
  'docs-astro/src/data/compare-examples.json',
  `${JSON.stringify(examples, null, 2)}\n`,
)
