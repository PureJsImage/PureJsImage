// node --expose-gc benchmark/image-relations/cost.ts CORPUS same|other|mirror [chrome|firefox]

import { chromium, firefox } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { match } from '../../src/locate/match.ts'
import { gray, sources } from './pairs.ts'

const [root = '', kind = 'same', runtime] = process.argv.slice(2)
const { test } = sources(root, false)
async function photo(index: number, mirror = false) {
  const file = test[index]
  if (!file) throw Error('Missing photo')
  return gray(sharp(file).resize(4000, 3000, { fit: 'fill' }).flop(mirror))
}
const part = await photo(0),
  whole = await photo(kind === 'other' ? 1 : 0, kind === 'mirror')
if (!runtime) {
  for (let i = 0; i < 4; i++) {
    global.gc?.()
    const start = performance.now(),
      r = match(part, whole)
    console.log(
      kind,
      r.answer,
      Math.round(performance.now() - start),
      process.memoryUsage().arrayBuffers,
      process.resourceUsage().maxRSS,
    )
  }
  // Measure separately from timing. Count all explicit typed array allocations,
  // including arrays already discarded, on one isolated run.
  let total = 0
  for (const type of [
    Uint8Array,
    Int32Array,
    Uint16Array,
    Uint32Array,
    Float32Array,
    Float64Array,
  ]) {
    Object.defineProperty(globalThis, type.name, {
      value: new Proxy(type, {
        construct(target, args: [number]) {
          const array = new target(...args)
          total += array.byteLength
          return array
        },
      }),
    })
  }
  match(part, whole)
  console.log('allocated', total)
} else {
  const browser =
    runtime === 'chrome' ? await chromium.launch({ channel: 'chrome' }) : await firefox.launch()
  try {
    const page = await browser.newPage()
    const { outputFiles } = await build({
      entryPoints: ['src/locate/match.ts'],
      bundle: true,
      write: false,
      globalName: 'matcher',
    })
    await page.route('http://localhost/**', (route) => {
      const path = new URL(route.request().url()).pathname
      return route.fulfill(
        path === '/'
          ? { contentType: 'text/html', body: '<html></html>' }
          : { body: Buffer.from(path === '/p' ? part.data : whole.data) },
      )
    })
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
    console.log(
      kind,
      await page.evaluate(async () => {
        const load = async (url: string) => ({
          width: 4000,
          height: 3000,
          data: new Uint8Array(await (await fetch(url)).arrayBuffer()),
        })
        const p = await load('/p'),
          w = await load('/w')
        return Array.from({ length: 4 }, () => {
          const start = performance.now(),
            r = matcher.match(p, w)
          return [r.answer, Math.round(performance.now() - start)]
        })
      }),
    )
  } finally {
    await browser.close()
  }
}
declare const matcher: typeof import('../../src/locate/match.ts')
