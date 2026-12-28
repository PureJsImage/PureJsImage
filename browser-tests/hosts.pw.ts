import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { report } from '../examples/cloudflare-dynamic-worker/sample.ts'

for (const host of ['page', 'worker']) {
  test(`${host} transfers both buffers and draws again after cancellation and refusal`, async ({
    page,
  }) => {
    const { outputFiles, metafile } = await build({
      entryPoints: ['browser-tests/host-job.ts'],
      bundle: true,
      format: 'esm',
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
