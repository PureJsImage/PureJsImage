import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

/** Run worker.ts in workerd on this computer. `before` is code that runs ahead of the Worker. */
export async function localWorker({ before = '', inspectorPort = 0 } = {}) {
  const { outputFiles } = await build({
    entryPoints: ['worker.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    minify: true,
    write: false,
    banner: { js: before },
  })
  const code = outputFiles[0]?.text
  assert(code)
  const workerd = new Miniflare({
    cf: false,
    telemetry: { enabled: false },
    ...(inspectorPort && { inspectorPort }),
    workers: [
      {
        config: {
          name: 'pdf-page',
          compatibilityDate: '2026-12-08',
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: code } },
          },
        },
      },
    ],
  })
  return { workerd, bytes: Buffer.byteLength(code) }
}
