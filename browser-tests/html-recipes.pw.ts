import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { docsVersion } from '../docs-astro/src/data/docs/catalog.ts'
import {
  cdnBase,
  gsfHeightsOutput,
  htmlFits,
  htmlFitsOutput,
  htmlGsf,
  htmlJpeg,
  htmlJpegOutput,
  htmlSamples,
  recipes,
} from '../docs-astro/src/data/recipes.ts'
import { isExports, resolveExport } from '../scripts/package-exports.ts'

// The one-file recipes import the published package from unpkg and fetch samples from
// purejsimage.com. CI must not depend on either, so this test serves both from the
// checkout: package subpaths resolve through package.json exports to the built dist/.
const pages = [
  { task: 'html-jpeg', html: htmlJpeg, output: htmlJpegOutput, sample: htmlSamples.jpeg },
  { task: 'html-gsf', html: htmlGsf, output: gsfHeightsOutput, sample: htmlSamples.gsf },
  { task: 'html-fits', html: htmlFits, output: htmlFitsOutput, sample: htmlSamples.fits },
] as const

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const packageJson: unknown = JSON.parse(await readFile('package.json', 'utf8'))
const exportsMap = isRecord(packageJson) ? packageJson.exports : undefined
if (!isExports(exportsMap)) throw new Error('package.json has no exports')

// Mirrors how unpkg resolves `purejsimage@<version>/<subpath>` for a browser import.
const exportTarget = (subpath: string) =>
  resolveExport(exportsMap, `./${subpath}`, ['browser', 'import'])

const cors = { 'access-control-allow-origin': '*' }
const root = resolve('.')
const insideRoot = (path: string) => path.startsWith(`${root}${sep}`)

async function serveOffline(page: Page): Promise<string[]> {
  const external: string[] = []
  await page.route(
    // WebKit also routes blob: URLs, such as the compressed photo. Leave those alone.
    (url) =>
      url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname !== '127.0.0.1'),
    async (route) => {
      const url = new URL(route.request().url())
      if (url.href.startsWith(cdnBase)) {
        const subpath = url.pathname.slice(new URL(cdnBase).pathname.length)
        const target = exportTarget(subpath)
        // A re-export keeps one module graph, as unpkg's redirect to dist/ does.
        if (target !== undefined)
          return route.fulfill({
            headers: cors,
            contentType: 'text/javascript',
            body: `export * from '${cdnBase}${target.slice(2)}'\n`,
          })
        const file = resolve(subpath)
        if (subpath.startsWith('dist/') && subpath.endsWith('.js') && insideRoot(file))
          return route.fulfill({
            headers: cors,
            contentType: 'text/javascript',
            body: await readFile(file),
          })
      } else if (url.origin === 'https://purejsimage.com') {
        const file = resolve('docs-astro/public', `.${url.pathname}`)
        if (insideRoot(file)) return route.fulfill({ headers: cors, body: await readFile(file) })
      } else if (url.origin === 'https://recipes.purejsimage.test') {
        const recipe = pages.find(({ task }) => url.pathname === `/${task}.html`)
        if (recipe) return route.fulfill({ contentType: 'text/html', body: recipe.html })
      }
      external.push(url.href)
      return route.abort()
    },
  )
  return external
}

for (const { task, html, output } of pages) {
  test(`the ${task} recipe runs unchanged against the built package`, async ({ page }) => {
    expect(html).toContain(`"purejsimage/": "${cdnBase}"`)
    const external = await serveOffline(page)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`https://recipes.purejsimage.test/${task}.html`)
    // The page prints the size from the published version. This build can encode a few bytes less.
    const printed = task === 'html-jpeg' ? /^640 x 395 8\d{4} bytes\s*$/u : output
    await expect(page.locator('#output')).toHaveText(printed, { timeout: 60_000 })
    if (task === 'html-jpeg') {
      const size = await page
        .locator('img')
        .evaluate((image) =>
          image instanceof HTMLImageElement
            ? image.decode().then(() => [image.naturalWidth, image.naturalHeight])
            : [],
        )
      expect(size).toEqual([640, 395])
    }
    expect(errors).toEqual([])
    expect(external).toEqual([])
  })
}

test('each one-file recipe is published, listed and linked', async ({ page, request }) => {
  const llms = await (await request.get('/llms.txt')).text()
  const agents = await (await request.get('/docs/agents.md')).text()
  const search = await (await request.get('/search.json')).text()
  const readme = await readFile('README.md', 'utf8')
  expect(llms.split('\n## ')[1]).toContain(cdnBase)
  expect(llms).not.toContain('Use the browser entry in a bundle')
  for (const { task, html, output, sample } of pages) {
    const recipe = recipes.find((item) => item.task === task)
    if (recipe === undefined) throw new Error(`Missing recipe ${task}`)
    const href = `/recipes/${task}.md`
    const url = `https://purejsimage.com${href}`
    expect(llms.split('\n## ')[1]).toContain(url)
    expect(agents).toContain(url)
    expect(readme).toContain(url)
    expect(search).toContain(`"markdown":"${href}"`)

    const response = await request.get(href)
    expect(response.ok(), href).toBe(true)
    const body = await response.text()
    expect(body.startsWith(`# ${recipe.title}\n`)).toBe(true)
    expect(body).toContain(`\`\`\`html\n${html.trim()}\n\`\`\``)
    expect(body).toContain(`\`\`\`text\n${output}\n\`\`\``)
    expect(body).toContain(sample)
    expect(body).toContain(`https://esm.sh/purejsimage@${docsVersion}/`)
    expect(body).toContain('`dist/codec-entries/jpeg.js`')
    expect(body).toContain('instanceof ImageError')
    expect(body).toContain('Chromium')
    expect(body).toContain(`https://purejsimage.com${recipe.page}`)

    // The guide links the recipe from the anchor the search entry uses.
    await page.goto(recipe.page)
    await expect(page.locator(`#html a[href="${href}"]`)).toBeVisible()
  }

  await page.goto('/homepage.html')
  for (const [area, href] of [
    ['#old-faithful', '/recipes/html-jpeg.md'],
    ['.thumbnail-example [data-runtime="browser"]', '/recipes/html-jpeg.md'],
    ['#measure-heights', '/recipes/html-gsf.md'],
  ] as const)
    await expect(page.locator(`${area} a[href="${href}"]`)).toHaveCount(1)
})
