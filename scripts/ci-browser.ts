import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test as base } from '@playwright/test'
import { inputs } from './ci-bundles.ts'

export { type Browser, expect, type Page } from '@playwright/test'

export function bundleReads(directory: string, url: string): string[] {
  const path = decodeURIComponent(new URL(url).pathname)
  if (url.startsWith('blob:')) return ['src/']
  if (path.endsWith('.wasm')) return ['src/accelerator-entries/']
  if (!/\.[cm]?js$/u.test(path)) return []
  const out =
    process.env.PUREJSIMAGE_BROWSER_SUITE === 'photos' ? 'browser-photos' : 'browser-tests'
  try {
    if (path.includes('..')) return ['src/']
    const list: unknown = JSON.parse(
      readFileSync(join(directory, 'benchmark/.tmp', out, `${path}.json`), 'utf8'),
    )
    if (
      Array.isArray(list) &&
      list.length &&
      list.every((file: unknown) => typeof file === 'string')
    )
      return list
  } catch {
    // Astro also emits chunks outside esbuild.
  }
  return ['src/']
}

const dir = process.env.PJI_RECORD
export const test = !dir
  ? base
  : base.extend<{ requests: undefined }>({
      requests: [
        async ({ context }, use, info) => {
          const start = performance.now()
          const file = relative(process.cwd(), info.file)
          const urls = new Set<string>()
          context.on('request', (request) => urls.add(request.url()))
          context.on('page', (page) => page.on('worker', (worker) => urls.add(worker.url())))
          await use(undefined)
          const reads = new Set([
            file,
            ...inputs,
            'benchmark/',
            'docs-astro/',
            'tests/fixtures/',
            'docs/',
            'packages/',
            'examples/',
            'scripts/',
            'package.json',
          ])
          const code = readFileSync(file, 'utf8')
          // Extra browser contexts bypass this fixture. A worker may also serve an opaque blob.
          if (/\bnew(Context|Page)\(/u.test(code) || !urls.size) reads.add('src/')
          for (const url of urls) {
            try {
              if (url.startsWith('http:')) reads.add(`request:${new URL(url).pathname}`)
              for (const path of bundleReads(`${dir}-bundles`, url)) reads.add(path)
            } catch {
              reads.add('src/')
            }
          }
          mkdirSync(dir, { recursive: true })
          writeFileSync(
            join(dir, `${randomUUID()}.json`),
            JSON.stringify({
              test: `${info.project.name}:${file}`,
              reads: [...reads],
              ms: Math.ceil(performance.now() - start),
            }),
          )
        },
        { auto: true },
      ],
    })
