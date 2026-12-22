import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { run } from '../src/blocks/node.ts'
import { tiledGeoTiff } from '../tests/helpers/stac-cog.ts'

/** An empty page that can load the library and the examples. */
async function serve(page: Page, address: string) {
  const { outputFiles } = await build({
    entryPoints: {
      blocks: 'src/blocks/index.ts',
      worker: 'examples/deep-zoom/worker.ts',
      client: 'examples/deep-zoom/client.ts',
      canvas: 'examples/deep-zoom/canvas.ts',
      leaflet: 'examples/deep-zoom/leaflet.ts',
      deck: 'examples/deep-zoom/deck.ts',
      openseadragon: 'examples/deep-zoom/openseadragon.ts',
    },
    platform: 'browser',
    format: 'esm',
    bundle: true,
    splitting: true,
    outdir: 'view',
    write: false,
  })
  const scripts = new Map(outputFiles.map((file) => [basename(file.path), file.text]))
  await page.route('**/view/*.js', (route) => {
    const body = scripts.get(basename(route.request().url()))
    // An empty script is a real one: the bundler makes one.
    return body === undefined
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: 'text/javascript', body })
  })
  await page.route('**/view.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto(address)
}
test.beforeEach(({ page, baseURL }) => serve(page, new URL('/view.html', baseURL).href))

const pyramid = () => readFile('tests/fixtures/cog/showcase-subifd-deflate-rotated.tif')
/** A turned photo that is large enough for the small decode. */
const photo = async () => {
  const [width, height] = [2408, 1801]
  const data = Buffer.alloc(width * height * 3)
  for (let i = 0; i < data.length; i++) data[i] = (i % 251) ^ ((i / width) & 127)
  return sharp(data, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 80 })
    .toBuffer()
}
/** A file as text, because messages to a page are JSON. */
const give = (page: Page, name: string, data: Buffer) =>
  page.evaluate(
    async ([name, text]) => {
      const bytes = Uint8Array.from(atob(text ?? ''), (letter) => letter.charCodeAt(0))
      Object.assign(globalThis, { file: new File([bytes], name ?? '') })
    },
    [name, data.toString('base64')],
  )

const steps = [{ blur: { sigma: 2, component: 1 } }, { threshold: { above: 100 } }]

test('gives the same tiles as Node.js', async ({ page }) => {
  for (const [name, data, program, select] of [
    ['cog.tif', await pyramid(), [], { dataset: 0 }],
    ['cog.tif', await pyramid(), steps, { dataset: 0 }],
    ['photo.jpg', await photo(), [], {}],
  ] as const) {
    const saved = { version: 1, open: select, steps: program } as const
    const view = await (await run(data, saved, { name })).view()
    const expected: string[] = []
    for (const [level, { columns, rows }] of view.levels.entries()) {
      const tile = await view.tile({ level, x: columns >> 1, y: rows >> 1 })
      const hash = createHash('sha256').update(tile.rgba)
      expected.push(`${level} ${tile.width}x${tile.height} ${hash.digest('hex')}`)
    }
    await view.close()
    await give(page, name, data)
    const found = await page.evaluate(
      async ({ path, json }) => {
        const api: typeof import('purejsimage/blocks') = await import(path)
        const view = await (await api.run(Reflect.get(globalThis, 'file'), JSON.parse(json))).view()
        const tiles: string[] = []
        for (const [level, { columns, rows }] of view.levels.entries()) {
          const { rgba, width, height } = await view.tile({
            level,
            x: columns >> 1,
            y: rows >> 1,
          })
          const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', rgba))
          const text = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
          tiles.push(`${level} ${width}x${height} ${text}`)
        }
        await view.close()
        return tiles
      },
      { path: '/view/blocks.js', json: JSON.stringify(saved) },
    )
    expect(found).toEqual(expected)
  }
})

test('runs in a worker with private storage and removes it', async ({
  baseURL,
  browserName,
  page: windowed,
  playwright,
}, info) => {
  // WebKit has no private storage without a profile on disk.
  const context =
    browserName === 'webkit' &&
    (await playwright.webkit.launchPersistentContext(info.outputPath('profile')))
  const page = context ? await context.newPage() : windowed
  if (context) await serve(page, new URL('/view.html', baseURL).href)
  await give(page, 'photo.jpg', await photo())
  const found = await page.evaluate(async () => {
    const load = (name: string) => import(`/view/${name}.js`)
    const { openView }: typeof import('../examples/deep-zoom/client.ts') = await load('client')
    const { showView }: typeof import('../examples/deep-zoom/canvas.ts') = await load('canvas')
    const root = await navigator.storage.getDirectory()
    const names = async () => {
      const found: string[] = []
      for await (const name of Reflect.get(root, 'keys').call(root)) found.push(name)
      return found.filter((name) => name.startsWith('purejsimage-view-')).length
    }
    const input = Reflect.get(globalThis, 'file')
    const colors: number[][] = []
    const stored: number[] = []
    for (const store of ['memory', 'disk'] as const) {
      const worker = new Worker('/view/worker.js', { type: 'module' })
      // Less memory than the copies of this photo need.
      const limits = { maxWorkingBytes: (store === 'disk' ? 12 : 64) * 2 ** 20 }
      const view = await openView(worker, { input, store, limits })
      const { bitmap, width, height } = await view.tile({ level: 0, x: 5, y: 6 })
      stored.push(await names())
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext('2d')
      context?.drawImage(bitmap, 0, 0)
      colors.push([...(context?.getImageData(0, 0, width, height).data ?? [])].slice(0, 4000))
      if (store === 'disk') {
        const screen = document.createElement('canvas')
        Object.assign(screen, { width: 600, height: 400 })
        const viewer = showView(screen, view)
        const complete = async () => {
          while (!viewer.complete()) await new Promise((resolve) => setTimeout(resolve, 20))
        }
        await complete()
        viewer.zoom(6)
        viewer.move(-300, -200)
        await complete()
        const pixels = screen.getContext('2d')?.getImageData(0, 0, 600, 400).data ?? []
        colors.push([pixels.filter((value, i) => i % 4 === 3 && value === 255).length])
      }
      await view.close()
      stored.push(await names())
    }
    return { colors, stored }
  })
  if (context) await context.close()
  const [memory, disk, screen] = found.colors
  expect(disk).toEqual(memory)
  expect(screen).toEqual([600 * 400])
  expect(found.stored.map((files) => files > 0)).toEqual([false, false, true, false])
})

test('serves OpenSeadragon, Leaflet and deck.gl', async ({ page }) => {
  await give(page, 'cog.tif', await pyramid())
  const found = await page.evaluate(async () => {
    const load = (name: string) => import(`/view/${name}.js`)
    const { openView }: typeof import('../examples/deep-zoom/client.ts') = await load('client')
    const osd: typeof import('../examples/deep-zoom/openseadragon.ts') = await load('openseadragon')
    const leaflet: typeof import('../examples/deep-zoom/leaflet.ts') = await load('leaflet')
    const deck: typeof import('../examples/deep-zoom/deck.ts') = await load('deck')
    const input = Reflect.get(globalThis, 'file')
    const missing = await openView(new Worker('/view/none.js', { type: 'module' }), {
      input,
    }).catch((error: Error) => typeof error.message === 'string')
    const worker = new Worker('/view/worker.js', { type: 'module' })
    const program = { version: 1, open: { dataset: 0 }, steps: [] } as const
    const view = await openView(worker, { input, program })

    // OpenSeadragon asks for level 0, the smallest one, and for the largest one.
    const source = osd.openSeadragonSource(view)
    const job = (z: number, x: number, y: number) => {
      const { promise, resolve, reject } = Promise.withResolvers<number[]>()
      const made = {
        src: source.getTileUrl(z, x, y),
        userData: {},
        finish: ({ width, height }: ImageBitmap) => resolve([width, height]),
        fail: (message: string) => reject(new Error(`failed: ${message}`)),
      }
      source.downloadTileStart(made)
      return { made, promise }
    }
    const osdSizes = [await job(0, 0, 0).promise, await job(source.maxLevel, 7, 3).promise]
    const stopped = job(source.maxLevel, 0, 0)
    source.downloadTileAbort(stopped.made)
    const osdStopped = await stopped.promise.catch((error: Error) =>
      /^failed: ./.test(error.message),
    )

    type Done = (error: unknown, tile: HTMLElement) => void
    let unload = (_event: { readonly tile: HTMLElement }) => {}
    const layer = leaflet.leafletLayer(
      {
        gridLayer: (options: object) => ({
          options: { ...options, minZoom: Reflect.get(options, 'minZoom') },
          createTile: (_at: object, done: Done) => {
            done(new Error('Replace this'), document.body)
            return document.body
          },
          on(_name: string, listener: typeof unload) {
            unload = listener
          },
        }),
      },
      view,
    )
    const drawn = await new Promise<HTMLElement>((resolve, reject) =>
      layer.createTile({ x: 0, y: 0, z: -3 }, (error, tile) =>
        error ? reject(error) : resolve(tile),
      ),
    )
    const gone = await new Promise((resolve) => {
      const tile = layer.createTile({ x: 1, y: 1, z: 0 }, (error) => resolve(Boolean(error)))
      unload({ tile })
    })

    class BitmapLayer {
      readonly props: object
      constructor(...props: object[]) {
        this.props = Object.assign({}, ...props)
      }
    }
    const tiles = deck.deckTiles(view, BitmapLayer)
    const tile = { index: { x: 1, y: 0, z: -2 } }
    const data = await tiles.getTileData(tile)
    const outside = await tiles.getTileData({ index: { x: 9, y: 0, z: -2 } })
    const made = tiles.renderSubLayers({ id: 'a', data, tile })
    await view.close()
    return {
      missing,
      osdSizes,
      osdStopped,
      leaflet: [Reflect.get(drawn, 'width'), Reflect.get(drawn, 'height'), gone],
      zoom: layer.options.minZoom,
      bounds: made && Reflect.get(made.props, 'bounds'),
      extent: tiles.extent,
      outside,
    }
  })
  expect(found).toEqual({
    missing: true,
    osdSizes: [
      [256, 128],
      [256, 256],
    ],
    osdStopped: true,
    leaflet: [256, 128, true],
    zoom: -3,
    bounds: [1024, 1024, 2048, 0],
    extent: [0, 0, 2048, 1024],
    outside: null,
  })
})

test('draws a projected scale bar on a south-first preview', async ({ page }) => {
  const bytes = tiledGeoTiff({
    width: 256,
    height: 192,
    bits: 16,
    tile: 64,
    epsg: 32610,
    transform: [2, 0, 400000, 0, 2, 4199616],
    sample: (_, y) => 191 - y,
  })
  await give(page, 'south.tif', Buffer.from(bytes))
  const lengths = await page.evaluate(async (path) => {
    const api: typeof import('purejsimage/blocks') = await import(path)
    const view = await api
      .openImage(Reflect.get(globalThis, 'file'))
      .scaleBar({ length: 40, color: '#ff00ff', size: 16 })
      .view({ tileSize: 64 })
    try {
      const lengths: number[] = []
      for (const [level, info] of view.levels.entries()) {
        const { rgba, width, height } = await view.tile({
          level,
          x: info.columns - 1,
          y: info.rows - 1,
        })
        let count = 0
        for (let y = height - 1; y >= 0 && !count; y--)
          for (let i = y * width * 4; i < (y + 1) * width * 4; i += 4)
            if (rgba[i] === 255 && rgba[i + 1] === 0 && rgba[i + 2] === 255) count++
        lengths.push(count)
      }
      return lengths
    } finally {
      await view.close()
    }
  }, '/view/blocks.js')
  expect(lengths).toEqual([20, 10, 5])
})
