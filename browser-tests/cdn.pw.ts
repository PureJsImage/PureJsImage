import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, normalize } from 'node:path'
import { expect, test } from '@playwright/test'
import { stagedPackage } from '../scripts/stage-package.ts'

// unpkg redirects the address of a package to its default file. jsDelivr serves that file in place,
// so its relative imports would start from the wrong folder.
const cdns = { unpkg: '/purejsimage@0.0.0', jsdelivr: '/npm/purejsimage@0.0.0' } as const

const photoPath = 'benchmark/corpus/files/hdr-surgery-synthetic-dual.jpg'

async function startCdn(html: (address: string) => string) {
  const requests: string[] = []
  const manifest: Record<string, string> = JSON.parse(
    await readFile(join(stagedPackage, 'package.json'), 'utf8'),
  )
  const server = createServer(async (request, response) => {
    const asked = normalize(new URL(request.url ?? '/', 'http://cdn').pathname)
    if (asked === '/page.html') {
      response.writeHead(200, { 'content-type': 'text/html' }).end(html(cdn))
      return
    }
    if (asked === '/favicon.ico') {
      response.writeHead(204).end()
      return
    }
    requests.push(asked)
    response.setHeader('access-control-allow-origin', '*')
    const base = asked.startsWith(cdns.jsdelivr) ? cdns.jsdelivr : cdns.unpkg
    if (asked === cdns.unpkg) {
      response.writeHead(302, { location: join(base, manifest.unpkg ?? '') }).end()
      return
    }
    const file = asked === cdns.jsdelivr ? (manifest.jsdelivr ?? '') : asked.slice(base.length)
    try {
      const body = await readFile(join(stagedPackage, file))
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(body)
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  // The page and the module have different origins, as they do with a CDN.
  const cdn = `http://127.0.0.1:${port}`
  return { page: `http://localhost:${port}/page.html`, requests, close: () => server.close() }
}

for (const [name, path] of Object.entries(cdns)) {
  test(`the ${name} address of the package works in a module script`, async ({ page }) => {
    const cdn = await startCdn(
      (address) => `<!doctype html>
<script type="module">
  import { allWebCodecs, convert, createImageLibrary, ImageError, inspect } from '${address}${path}'
  window.api = { allWebCodecs, convert, createImageLibrary, ImageError, inspect }
</script>`,
    )
    try {
      const photo = await readFile(photoPath)
      const raman = await readFile('tests/fixtures/scientific-containers/raman.wdf')
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => errors.push(`${message.text()} ${message.location().url}`))
      await page.goto(cdn.page)
      await page.waitForFunction(() => 'api' in window)
      const loaded = cdn.requests.length
      const thumbnail = await page.evaluate(
        async (bytes) => {
          const { api } = window as unknown as { api: typeof import('purejsimage/browser') } & {
            api: typeof import('purejsimage/codecs/web')
          }
          const images = api.createImageLibrary(api.allWebCodecs)
          const image = await images.open(new Blob([Uint8Array.from(bytes)]))
          const output = await image.resize({ width: 64 }).webp().toUint8Array()
          const { format, width } = await (await images.open(output)).metadata()
          const refused = await images.open(new Uint8Array(64)).catch((error: unknown) => error)
          return [format, width, refused instanceof api.ImageError]
        },
        [...photo],
      )
      expect(thumbnail).toEqual(['webp', 64, true])
      const changed = cdn.requests.length
      const recipe = await page.evaluate(
        async (bytes) => {
          const { api } = window as unknown as { api: typeof import('purejsimage/browser') }
          const photo = new Blob([Uint8Array.from(bytes)])
          const small = await api.convert(photo, { format: 'webp', width: 64 })
          return [small.mimeType, small.width]
        },
        [...photo],
      )
      expect(recipe).toEqual(['image/webp', 64])
      const converted = cdn.requests.length
      // Four small files with limits and picture choice are shared. Finding the format of a
      // scientific file stays out.
      const inspection = cdn.requests.filter((file) => file.includes('/dist/inspect/'))
      expect(inspection.map((file) => file.split('/').at(-1)).sort()).toEqual([
        'describe.js',
        'geometry.js',
        'limits.js',
        'pictures.js',
      ])
      const reader = await page.evaluate(
        async (bytes) => {
          const { api } = window as unknown as { api: typeof import('purejsimage/browser') }
          const report = await api.inspect(new File([Uint8Array.from(bytes)], 'raman.wdf'))
          return report.reader?.id
        },
        [...raman],
      )
      expect(reader).toBe('purejsimage/wdf')
      // This error comes from a file outside the bundle.
      const refused = await page.evaluate(() => {
        const { api } = window as unknown as { api: typeof import('purejsimage/browser') }
        return api
          .convert(new Blob(['text']), { format: 'webp' })
          .then(() => 'converted')
          .catch((error: unknown) => error instanceof api.ImageError)
      })
      expect(refused).toBe(true)
      expect(cdn.requests.some((file) => file.endsWith('/dist/inspect/index.js'))).toBe(true)
      expect(errors).toEqual([])
      test.info().annotations.push({
        type: 'requests',
        description: `${loaded} to load, ${changed - loaded} to resize, ${converted - changed} more for convert, ${cdn.requests.length - converted} to inspect`,
      })
    } finally {
      cdn.close()
    }
  })
}

test('the page in the convert guide works from a CDN', async ({ page }) => {
  const guide = await readFile('docs/convert.md', 'utf8')
  const html = /^```html\n(.*?)^```$/msu.exec(guide)?.[1]
  const address = 'https://cdn.jsdelivr.net/npm/purejsimage'
  if (!html?.includes(`'${address}'`)) throw new Error('docs/convert.md has no CDN example')
  const cdn = await startCdn((origin) => html.replace(address, `${origin}${cdns.jsdelivr}`))
  try {
    await page.goto(cdn.page)
    await expect.poll(() => cdn.requests.length).toBeGreaterThan(1)
    await page.waitForFunction(() => document.querySelector('input')?.onchange != null)
    // convert never enlarges, so this photo must be wider than the 480 pixels in the guide.
    await page.locator('input').setInputFiles('docs-astro/public/assets/readme/hubble-galaxy.jpg')
    await expect(page.locator('img')).toHaveJSProperty('naturalWidth', 480)
  } finally {
    cdn.close()
  }
})
