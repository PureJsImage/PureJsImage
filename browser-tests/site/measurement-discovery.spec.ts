import { createHash } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { docsVersion } from '../../docs-astro/src/data/docs/catalog.ts'
import { measurementGuides } from '../../docs-astro/src/data/measurement-guides.ts'
import { measurementPages } from '../../docs-astro/src/data/measurement-pages.ts'

const queries = {
  WDF: 'raman',
  'Raman ratio': 'raman',
  BCF: 'eds',
  'EDAX SPD': 'edax',
  'MLA xpoints': 'mla-xpoints',
  fibTOF: 'tofwerk',
  'landmark fit': 'registered',
  'predict on patches': 'patches',
  EDS: 'eds',
  NDVI: 'measurements',
  'HDF5 cache': 'hdf5',
  'verify bundle': 'reproducibility',
  'OME-Zarr writer': 'ome-zarr-writing',
}

test('find each measurement guide by keyboard and visit the first match', async ({ page }) => {
  await page.goto('/')
  const input = page.getByRole('searchbox', { name: 'Search documentation' })
  for (const [q, slug] of Object.entries(queries)) {
    await page.keyboard.press('Control+k')
    await input.fill(q)
    await expect(page.locator('#docs-search nav a').first()).toHaveAttribute(
      'href',
      `/scientific/${slug}/`,
    )
    await page.keyboard.press('Escape')
  }
  await page.keyboard.press('Control+k')
  await input.fill('Raman ratio')
  await input.press('Enter')
  await expect(page).toHaveURL(/\/scientific\/raman\/$/u)
  await expect(page.locator('#sp-run')).toBeEnabled()
})

test('reach the examples from existing scientific pages on a tablet', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const paths: Record<string, string> = {
    '/': 'raman',
    '/scientific/': 'eds',
    '/scientific/platform/': 'reproducibility',
    '/scientific-formats/': 'hdf5',
    '/ome-zarr/': 'ome-zarr-writing',
    '/geo/': 'measurements/#ndvi',
    '/guides/': 'ome-zarr-writing',
    '/docs/science/': 'raman',
    '/api/': 'spectral-windows',
    '/scientific/envi/': 'spectral-windows',
  }
  for (const [href, slug] of Object.entries(paths)) {
    const response = await page.goto(href)
    expect(response?.status(), href).toBe(200)
    const target = slug.includes('#') ? slug : `${slug}/`
    await expect(page.locator(`main a[href="/scientific/${target}"]`).first(), href).toBeAttached()
    if (href === '/geo/')
      expect(
        await page.locator('#satellite .geo-code-footer p').evaluate((p) => p.clientWidth),
      ).toBeGreaterThan(250)
    if (href === '/scientific/envi/') {
      await page.getByRole('link', { name: 'Source and checksums', exact: true }).click()
      await expect(page.locator('#apple-skin-and-flesh')).toHaveText('Apple skin and flesh')
      await expect(
        page.locator('article a[href="https://doi.org/10.5281/zenodo.20719557"]'),
      ).toHaveCount(1)
      await expect(page.getByRole('link', { name: 'Download Markdown' })).toHaveAttribute(
        'href',
        '/demo-data/scientific/SOURCES.md',
      )
    }
  }
})

test('publish measurement guides with the current reference and preserve the previous one', async ({
  page,
  request,
}) => {
  const map = await (await request.get('/sitemap-0.xml')).text()
  const llms = await (await request.get('/llms.txt')).text()
  const current: unknown = await (await request.get('/docs/index.json')).json()
  expect(current).toMatchObject({ measurementGuides })
  const versioned: unknown = await (await request.get(`/docs/v/${docsVersion}/index.json`)).json()
  expect(versioned).toMatchObject({ measurementGuides })
  const previous: unknown = await (await request.get('/docs/v/0.27.0/index.json')).json()
  expect(previous).not.toHaveProperty('measurementGuides')
  for (const guide of measurementGuides) {
    expect(map).toContain(`https://purejsimage.com${guide.href}`)
    expect(llms).toContain(guide.markdown)
    const md = await request.get(guide.markdown)
    expect(md.status(), guide.href).toBe(200)
    expect(await md.text()).toMatch(/^# .+\n/u)
    await page.goto(guide.href)
    await expect(page.locator('h1')).toHaveCount(1)
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute(
      'href',
      `https://purejsimage.com${guide.href}`,
    )
    await expect(page.locator('meta[name=description]')).toHaveAttribute('content', /.{25,}/u)
    if (measurementPages.includes(guide)) {
      await expect(page.getByRole('navigation', { name: 'Guide navigation' })).toContainText(
        `PureJsImage ${docsVersion}`,
      )
    }
    await expect(page.locator('link[rel=alternate][type="text/markdown"]')).toHaveAttribute(
      'href',
      guide.markdown,
    )
    const problems = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLAnchorElement>('main a[href^="#"]')]
        .filter((a) => !document.getElementById(decodeURIComponent(a.hash.slice(1))))
        .map((a) => a.hash),
    )
    expect(problems, guide.href).toEqual([])
  }
})

test('serve every sample with the published length and digest', async ({ request }) => {
  const manifest: unknown = await (await request.get('/measurements/v1/manifest.json')).json()
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('files' in manifest) ||
    !Array.isArray(manifest.files)
  )
    throw new Error('Missing public files')
  expect(manifest.files.length).toBeGreaterThan(16)
  for (const raw of manifest.files) {
    const row: unknown = raw
    if (
      !row ||
      typeof row !== 'object' ||
      !('name' in row) ||
      typeof row.name !== 'string' ||
      !/^[\w.-]+$/u.test(row.name)
    )
      throw new Error('Invalid sample name')
    const response = await request.get(`/measurements/v1/${row.name}`)
    expect(response.status(), row.name).toBe(200)
    const bytes = await response.body()
    expect(row).toMatchObject({
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
  }
})

test('@smoke inspect a height and fetch the matching binary only after confirmation', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname
    if (path.endsWith('square.bin') || path.endsWith('square.hdr')) requests.push(path)
  })
  await page.goto('/')
  const inspector = page.getByRole('link', { name: 'Inspect your own image', exact: true })
  await expect(inspector).toBeInViewport()
  await inspector.click()
  await expect(page.locator('#app')).toHaveAttribute('data-ready', '')
  await page
    .locator('#pick-files')
    .setInputFiles('docs-astro/public/demo-data/scientific/hela/hela-z.gsf')
  const facts = page.locator('#panel-facts')
  await expect(facts).toContainText('Gwyddion Simple Field')
  await facts.getByRole('button', { name: 'Read a value' }).click()
  await expect(page.locator('#reading-0')).toContainText('nm')
  await expect(page.locator('#palette')).toHaveValue('grayscale')
  await facts.locator('.json summary').click()
  await expect(page.locator('#inspection')).toContainText('purejsimage/gsf')

  await page.locator('#open').click()
  await page.locator('[data-sample="header"]').click()
  await expect(facts.locator('.notice')).toBeVisible()
  expect(requests).toEqual(['/demo-data/scientific/apple/square.hdr'])
  await facts.getByRole('button', { name: 'Add square.bin' }).click()
  await expect(facts).toContainText('square.hdr, square.bin')
  const band = page.locator('#steps input[type="number"]').first()
  await band.fill('35')
  await band.press('Tab')
  await facts.getByRole('button', { name: 'Read a value' }).click()
  await page.getByLabel('X of point A').fill('8')
  await page.getByLabel('X of point A').press('Tab')
  await page.getByLabel('Y of point A').fill('12')
  await page.getByLabel('Y of point A').press('Tab')
  await expect(page.locator('#reading-0')).toHaveText('0.9046311')
  await page.locator('#tab-code').click()
  await page.locator('#language').selectOption('command')
  await expect(page.locator('#code')).toContainText('channel=35')

  await page.locator('#open').click()
  await page.locator('[data-sample="animation"]').click()
  await expect(page.locator('#file-facts')).toContainText('JPEG XL')
  const frame = page.locator('#steps input[type="number"]').first()
  await frame.fill('2')
  await frame.press('Tab')
  await page.locator('#language').selectOption('browser')
  await expect(page.locator('#code')).toContainText('frame: 2')
})
