import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { defaults, exampleCode, hosts } from '../docs-astro/src/scripts/upload-worker/settings.ts'

const route = '/image-upload-test/'
const input = resolve('docs-astro/public/demo-data/upload/sideways.jpg')
test('the four displayed programs make the same three upright copies', async ({ page }) => {
  await page.goto(route)
  for (const host of hosts) {
    await page.getByRole('button', { name: host, exact: true }).click()
    expect(await page.locator('#snippet').textContent()).toBe(exampleCode(defaults, host))
  }
  const folder = mkdtempSync(join(tmpdir(), 'upload-'))
  try {
    // Node resolves from this checkout. Change directories only after loading the module.
    const node = (source: string) =>
      execFileSync(process.execPath, ['--input-type=module', '-', input], {
        input: `process.chdir(${JSON.stringify(folder)})\n${source}`,
        encoding: 'utf8',
      })
    node(exampleCode(defaults, 'Node.js'))
    const lambda = node(`${exampleCode(defaults, 'Lambda')}
import {readFileSync} from 'node:fs'
const answer=await handler({image:readFileSync(process.argv[2]).toString('base64')})
console.log(Object.values(answer).map(x=>x.image).join(' '))`)
      .trim()
      .split(' ')
    const bundle = await build({
      stdin: {
        contents:
          exampleCode(defaults, 'Browser') +
          '\n' +
          "import endpoint from './endpoint.js'; globalThis.endpoint=endpoint",
        resolveDir: process.cwd(),
      },
      plugins: [
        {
          name: 'example',
          setup(api) {
            api.onResolve({ filter: /^\.\/endpoint\.js$/ }, () => ({
              path: 'endpoint',
              namespace: 'upload',
            }))
            api.onLoad({ filter: /.*/, namespace: 'upload' }, () => ({
              contents: exampleCode(defaults, 'Worker'),
              resolveDir: process.cwd(),
            }))
          },
        },
      ],
      tsconfigRaw: {},
      bundle: true,
      format: 'esm',
      platform: 'browser',
      write: false,
      metafile: true,
    })
    expect(Object.keys(bundle.metafile.inputs).some((key) => key === 'dist/convert/index.js')).toBe(
      true,
    )
    const body = bundle.outputFiles[0]?.text
    if (!body) throw Error('Missing browser example')
    await page.route('/upload-example', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<input type="file"><output></output>' }),
    )
    await page.goto('/upload-example')
    await page.addScriptTag({ type: 'module', content: body })
    await page.locator('input').setInputFiles(input)
    await expect(page.locator('output a')).toHaveCount(3)
    const images = await page.evaluate(async () => {
      const file = document.querySelector('input')?.files?.[0]
      const scope: unknown = globalThis
      if (!file || !scope || typeof scope !== 'object' || !('endpoint' in scope))
        throw Error('No input')
      const endpoint = scope.endpoint
      if (
        !endpoint ||
        typeof endpoint !== 'object' ||
        !('fetch' in endpoint) ||
        typeof endpoint.fetch !== 'function'
      )
        throw Error('No handler')
      const reply: unknown = await endpoint.fetch({ method: 'POST', body: file.stream() })
      if (!(reply instanceof Response)) throw Error('No response')
      if (!reply.ok) throw Error(await reply.text())
      const data = await reply.formData()
      const result = []
      for (const a of document.querySelectorAll<HTMLAnchorElement>('output a')) {
        const part = data.get(a.download.split('.')[0] ?? '')
        if (!(part instanceof Blob)) throw Error('Missing copy')
        const bytes = await (await fetch(a.href)).arrayBuffer()
        const encode = (buffer: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)))
        result.push([encode(bytes), encode(await part.arrayBuffer())])
      }
      return result
    })
    for (const [i, key] of ['small', 'medium', 'large'].entries()) {
      const expected = readFileSync(join(folder, `${key}.webp`))
      expect(await sharp(expected).metadata()).toMatchObject({
        format: 'webp',
        width: [128, 256, 480][i],
      })
      expect(lambda[i]).toBe(expected.toString('base64'))
      expect(images[i]).toEqual([lambda[i], lambda[i]])
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('only previews load at first and HEIC needs a new choice on every file', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (req) => requests.push(req.url()))
  await page.goto(route)
  await expect(page.locator('#drop')).toBeVisible()
  expect(requests.some((url) => /upload\/(?!thumbs|$)/.test(url))).toBe(false)
  await page.locator('[data-id=heic]').press('Enter')
  await expect(page.locator('#allow')).toBeVisible()
  expect(requests.some((url) => /\/heic-[\w-]+\.js/.test(url))).toBe(false)
  await page.locator('#allow').click()
  await expect(page.locator('#outputs a')).toHaveCount(3)
  await page.locator('#pick').setInputFiles('docs-astro/public/demo-data/upload/galaxy.heic')
  await expect(page.locator('#allow')).toBeVisible()
  expect(
    requests.filter(
      (url) => /^https?:/.test(url) && new URL(url).origin !== new URL(page.url()).origin,
    ),
  ).toEqual([])
})

test('replacement, cancellation, page selection and refused limits', async ({ page }) => {
  await page.goto(route)
  await page.locator('[data-id=large]').click()
  await page.locator('#cancel').click()
  await expect(page.locator('#gallery')).toBeVisible()
  await page.locator('[data-id=large]').click()
  await page.locator('#pick').setInputFiles(input)
  await expect(page.locator('#facts')).toContainText('Orientation 6')
  await page.locator('[name=limit]').selectOption('1')
  await expect(page.locator('#afterTitle')).toHaveText('No output')
  await expect(page.locator('#outputs a')).toHaveCount(0)
  await page.locator('#back').click()
  await page.locator('[data-id=fax]').click()
  await expect(page.locator('#afterTitle')).toContainText('Page 2')
  await page.locator('[name=page]').selectOption({ value: '0' })
  await expect(page.locator('#snippet')).toContainText('"frame":0')
  await expect(page.locator('#outputs a')).toHaveCount(3)
  await expect(page.locator('#heading')).toHaveText('Two-page fax')
  await expect(page.locator('#afterTitle')).toContainText('Page 1')
})
test('the examples and instructions work without scripts', async ({ browser }) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 750 },
  })
  await page.goto(route)
  await expect(page.locator('#gallery img')).toHaveCount(20)
  await expect(page.locator('#snippet')).toContainText('convertMany')
  await expect(page.locator('#drop')).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.close()
})

test('all examples show a result and the interrupted scan has no download', async ({ page }) => {
  await page.goto(route)
  const buttons = page.locator('#gallery button')
  await expect(buttons).toHaveCount(20)
  for (const button of await buttons.all()) {
    const id = await button.getAttribute('data-id')
    if (id === 'heic') continue
    await button.click()
    await expect(page.locator('#report'), id ?? '').toBeVisible({ timeout: 30000 })
    await expect(page.locator('#progress')).toBeHidden()
    await expect(page.locator('#outputs a')).toHaveCount(id === 'cut' ? 0 : 3)
    if (id === 'motion') await expect(page.locator('#before video')).toHaveCount(1)
    if (
      ['apng', 'adobe', 'sideways', 'p3', 'logo', 'cut', 'fax', 'depth', 'hdr'].includes(id ?? '')
    )
      await expect(page.locator('#before img')).toHaveCount(1)
    await page.locator('#back').click()
  }
})

test('small and large screens keep the controls, comparisons and code in view', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(route)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t
    }, theme)
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(page.locator('[data-id=hdr] img')).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await page.locator('[data-id=position]').press('Enter')
      await expect(page.locator('#heading')).toBeFocused()
      await expect(page.locator('#before')).toContainText('position is still')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await page.locator('#back').click()
      await expect(page.locator('[data-id=position]')).toBeFocused()
    }
  }
})
test('format, quality and a known bound follow the latest settings', async ({ page }) => {
  await page.goto(route)
  await page.locator('[data-id=position]').click()
  await page.locator('[name=format]').selectOption('jpeg')
  await page.locator('[name=quality]').fill('72')
  await page.locator('[name=limit]').selectOption('128')
  await expect(page.locator('#outputs a')).toHaveCount(3)
  await expect(page.locator('#plan')).toContainText('Upper bound')
  await expect(page.locator('#bars .fill')).toHaveCount(3)
  for (const bar of await page.locator('#bars .fill').all()) await expect(bar).toBeVisible()
  await expect(page.locator('#snippet')).toHaveText(
    exampleCode({ ...defaults, quality: 72, format: 'jpeg', limit: 128 }, 'Browser'),
  )
  await page.locator('[name=limit]').selectOption('0')
  await page.locator('[name=format]').selectOption('avif')
  await expect(page.locator('#afterTitle')).toContainText('AVIF', { timeout: 30000 })
  await expect(page.locator('#outputs a').last()).toHaveAttribute('download', 'large.avif')
})

test('a dropped file named position.jpg shows only what its pixels and tags support', async ({
  page,
}) => {
  const sent: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET' || req.url().includes('position.jpg')) sent.push(req.url())
  })
  await page.goto(route)
  await expect(page.locator('#drop')).toBeVisible()
  const dataTransfer = await page.evaluateHandle((encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'position.jpg', { type: 'image/jpeg' }))
    return data
  }, readFileSync(input).toString('base64'))
  await page.locator('#drop').dispatchEvent('drop', { dataTransfer })
  await expect(page.getByRole('heading', { name: 'position.jpg' })).toBeFocused()
  await expect(page.locator('#facts')).toContainText('Orientation 6')
  await expect(page.locator('#facts')).not.toContainText('position')
  await expect(page.getByRole('img', { name: 'Ignore orientation' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Download large' })).toBeVisible()
  expect(sent).toEqual([])
  await page
    .locator('#pick')
    .setInputFiles({ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('bad') })
  await expect(page.locator('#failure')).toContainText('Could not make')
  await expect(page.locator('#outputs a')).toHaveCount(0)
})
