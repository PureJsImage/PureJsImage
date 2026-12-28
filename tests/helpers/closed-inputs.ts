import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { openPdfPages } from '../../src/pdf-pages/index.ts'
import { openView } from '../../src/view/browser.ts'
import { pdf } from './pdf.ts'

async function closePage() {
  const input = Uint8Array.from(pdf())
  const bytes = new WeakRef(input.buffer)
  const font = new Uint8Array(32)
  const words = () => ({ by: 'reader', words: [] })
  const pages = await openPdfPages(input, { fonts: { font }, words })
  await pages.text(1)
  pages.close()
  return { bytes, pages, font: new WeakRef(font), words: new WeakRef(words) }
}

async function closeView() {
  const input = Uint8Array.from(readFileSync('tests/fixtures/color/gray2.png'))
  const bytes = new WeakRef(input.buffer)
  const view = await openView(input)
  const tiles = view.tiles()
  await view.close()
  return { bytes, view, tiles }
}

// Keep the closed handles across collections. Their public results still work.
const document = await closePage()
const image = await closeView()
for (let i = 0; i < 4; i++) {
  await setImmediate()
  globalThis.gc?.()
}
if (document.bytes.deref()) console.log('PDF input')
if (document.font.deref()) console.log('PDF font')
if (document.words.deref()) console.log('PDF word reader')
if (image.bytes.deref()) console.log('Image input')
assert.equal(document.pages.pages.length, 1)
await assert.rejects(document.pages.text(1), /Open the PDF again/)
assert(image.view.overview.bytes.length)
await assert.rejects(image.tiles[Symbol.asyncIterator]().next(), /closed/)
await assert.rejects(image.view.zoom(image.view.overview.region), /closed/)
await image.view.close()
