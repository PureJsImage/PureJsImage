import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { report } from '../examples/cloudflare-dynamic-worker/sample.ts'

test.describe.configure({ mode: 'default' })

async function hostBundle() {
  const { outputFiles, metafile } = await build({
    entryPoints: ['browser-tests/host-job.ts'],
    bundle: true,
    format: 'esm',
    minify: true,
    platform: 'browser',
    write: false,
    tsconfigRaw: {},
    metafile: true,
  })
  const code = outputFiles[0]?.text
  if (
    !code ||
    !Object.keys(metafile.inputs).some((path) => path.startsWith('dist/')) ||
    Object.keys(metafile.inputs).some((path) => path.includes('node_modules'))
  )
    throw Error('Missing host test bundle')
  return code
}

let bundle: Promise<string> | undefined
for (const host of ['page', 'worker']) {
  test(`${host} transfers both buffers and draws again after cancellation and refusal`, async ({
    page,
  }) => {
    bundle ??= hostBundle()
    const code = await bundle
    await page.route('/host.html', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
    )
    await page.route('/host.mjs', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: code }),
    )
    await page.goto('/host.html')
    const result = await page.evaluate(
      async ({ host, bytes }) => {
        const url = '/host.mjs'
        const channel = new MessageChannel()
        const worker = host === 'worker' ? new Worker(url, { type: 'module' }) : undefined
        try {
          if (!worker) await import(url)
          const input = Uint8Array.from(bytes)
          return await new Promise<number[]>((resolve, reject) => {
            let output: Uint8Array | undefined
            if (worker) worker.onerror = (event) => reject(Error(event.message))
            channel.port1.onmessage = ({ data }: MessageEvent<unknown>) => {
              if (data instanceof Uint8Array) output = data
              else if (data === 'closed' && output) resolve(Array.from(output))
              else reject(Error(String(data)))
            }
            const transfer = [input.buffer, channel.port2]
            if (worker) worker.postMessage(input, transfer)
            else window.postMessage(input, location.origin, transfer)
            if (input.byteLength !== 0) reject(Error('Input still attached'))
          })
        } finally {
          worker?.terminate()
          channel.port1.close()
          channel.port2.close()
        }
      },
      { host, bytes: Array.from(report()) },
    )
    const png = PNG.sync.read(Buffer.from(result))
    expect([png.width, png.height]).toEqual([80, 40])
    expect(png.data.some((value) => value < 255)).toBe(true)
  })
}

test('decodes a PNG and writes it again without compression streams', async ({ page }) => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
      import { createImageLibrary } from './src/browser.ts'
      import { pngCodec } from './src/codec-entries/png.ts'
      export const images=createImageLibrary([pngCodec])
    `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'portable',
    minify: true,
    write: false,
  })
  const content = outputFiles[0]?.text
  if (!content) throw Error('Missing PNG bundle')
  await page.evaluate(() => {
    for (const name of ['DecompressionStream', 'CompressionStream', 'Blob'])
      Object.defineProperty(globalThis, name, { value: undefined })
  })
  await page.addScriptTag({ content })
  const png = new PNG({ width: 5, height: 4 })
  for (let i = 0; i < png.data.length; i++) png.data[i] = i * 3
  const result = await page.evaluate(
    async (input) => {
      const image = await portable.images.open(Uint8Array.from(input))
      return Array.from(await image.png().toUint8Array())
    },
    Array.from(PNG.sync.write(png)),
  )
  expect(PNG.sync.read(Buffer.from(result)).data).toEqual(png.data)
})

declare const portable: {
  images: ReturnType<typeof import('../src/browser.ts').createImageLibrary>
}
