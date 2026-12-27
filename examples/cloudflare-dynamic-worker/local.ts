import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

export async function local(
  text: string,
  binding: boolean | 'both' = false,
  session = '',
  inspectorPort = 0,
  before = '',
) {
  const result = await build({
    absWorkingDir: import.meta.dirname,
    entryPoints: ['worker.ts'],
    bundle: true,
    external: ['cloudflare:workers', 'job', './library.txt'],
    format: 'esm',
    write: false,
  })
  const host = result.outputFiles[0]?.text
  assert(host)
  return new Miniflare({
    cf: false,
    telemetry: { enabled: false },
    ...(inspectorPort && { inspectorPort }),
    workers: (binding === 'both' ? [false, true] : [binding]).map((inHost, index) => ({
      config: {
        name: index === 1 ? 'bound' : 'host',
        compatibilityDate: '2026-12-08',
        env: { LOADER: { type: 'worker-loader' }, SESSION: { type: 'text', value: session } },
        manifest: {
          mainModule: 'host.js',
          modules: {
            'host.js': { type: 'esm', contents: before + host },
            'library.txt': { type: 'text', contents: inHost ? '' : text },
            job: { type: 'esm', contents: inHost ? text : 'export function run(){}' },
          },
        },
      },
    })),
  })
}

export async function post(worker: Miniflare, code: string, file: Uint8Array, bound = false) {
  const init = {
    method: 'POST',
    headers: {
      'Content-Length': String(Buffer.byteLength(code) + file.length),
      'Agent-Bytes': String(Buffer.byteLength(code)),
    },
    body: Buffer.concat([Buffer.from(code), file]),
  }
  return bound
    ? (await worker.getWorker('bound')).fetch('http://host/', init)
    : worker.dispatchFetch('http://host/', init)
}
