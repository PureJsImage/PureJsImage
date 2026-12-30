import { readFileSync } from 'node:fs'
import { expect as check, type Page, test } from '@playwright/test'

import { tabKey } from './mac-webkit.ts'

// Most checks wait for a conversion. WebKit can need more than five seconds on a busy CI machine.
const expect = check.configure({ timeout: 30000 })
const route = '/image-upload-test/'
async function names(page: Page) {
  const main = page.locator('#main')
  for (const control of await main.locator('a, button, input, select, pre[tabindex]').all()) {
    if (await control.isVisible()) await expect(control).toHaveAccessibleName(/\S/)
  }
  for (const summary of await main.locator('summary:visible').all())
    await expect(summary).toHaveText(/\S/)
  const tree = await main.ariaSnapshot()
  expect(tree).toContain('button "Choose a file"')
  return tree
}

test('keyboard order, control names and one result announcement', async ({ page, browserName }) => {
  await page.goto(route)
  await expect(page.locator('#pick')).toBeVisible()
  expect(await names(page)).toContain('Sideways photo')
  const notices = await page.evaluateHandle(() => {
    const results: string[] = []
    const live = document.getElementById('resultStatus')
    if (!live) throw Error('No live region')
    new MutationObserver(() => {
      if (live.textContent) results.push(live.textContent)
    }).observe(live, { childList: true })
    return results
  })
  const tab = async (selector: string) => {
    await page.keyboard.press(tabKey(browserName))
    await expect(page.locator(selector)).toBeFocused()
  }
  await page.locator('#pick').focus()
  await tab('[data-id=sideways]')
  await tab('[data-id=adobe]')
  await page.keyboard.press('Enter')
  await expect(page.locator('#heading')).toBeFocused()
  await tab('#back')
  await tab('#slider')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('#slider')).toHaveAttribute(
    'aria-valuetext',
    '51% left picture, 49% right picture',
  )
  const tree = await names(page)
  for (const label of [
    'heading "Adobe RGB map"',
    'slider "Compare pictures"',
    'img "Color profile ignored"',
    'img "Adobe RGB map, WebP web copy',
    'combobox "Metadata"',
    'button "Copy code"',
  ])
    expect(tree).toContain(label)
  await expect(page.locator('#resultStatus')).toHaveRole('status')
  await expect(page.locator('#resultStatus')).toHaveAttribute('aria-atomic', 'true')
  await expect(page.locator('#main [tabindex]:not([tabindex="0"],[tabindex="-1"])')).toHaveCount(0)
  await page.locator('[name=format]').focus()
  await tab('[name=quality]')
  await tab('[name=metadata]')
  await tab('[name=limit]')
  await tab('#outputs a:first-of-type[download^="small"]')
  await tab('#outputs a[download^="large"]')
  await tab('#checked summary')
  await tab('#share')
  await tab('#hosts button:first-child')
  await page.locator('[name=quality]').fill('71')
  await page.locator('[name=metadata]').selectOption('basic')
  await expect(page.locator('#progress')).toBeHidden()
  expect(await notices.jsonValue()).toEqual([expect.stringContaining('2 downloads ready')])
  await page.locator('#back').press('Enter')
  await expect(page.locator('[data-id=adobe]')).toBeFocused()
})

test('reduced motion stops animated previews and keeps the animated downloads', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`${route}?example=apng`)
  await expect(page.locator('#outputs img[data-still]')).toHaveCount(2)
  const still = () =>
    page
      .locator('#outputs img')
      .evaluateAll((nodes) =>
        nodes.every((img) => img.getAttribute('src') === img.getAttribute('data-still')),
      )
  expect(await still()).toBe(true)
  expect(
    await page.locator('#main').evaluate((main) => main.getAnimations({ subtree: true }).length),
  ).toBe(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(still).toBe(false)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(still).toBe(true)
})

test('opening, changing, downloading and sharing a local file only fetch site assets', async ({
  page,
}) => {
  const requests: { url: string; method: string; body: string | null }[] = []
  page
    .context()
    .on('request', (r) => requests.push({ url: r.url(), method: r.method(), body: r.postData() }))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (value: string) => {
          document.documentElement.dataset.copied = value
        },
      },
    })
  })
  const workers: string[] = []
  page.on('worker', (worker) => workers.push(worker.url()))
  await page.goto(route)
  await expect(page.locator('#pick')).toBeVisible()
  expect(workers).toEqual([])
  expect(requests.some((r) => /\/(bmp|jpeg|heic|png|webp|entry)-[\w-]+\.js/.test(r.url))).toBe(
    false,
  )
  const origin = new URL(page.url()).origin
  const secret = 'holiday-private-82412'
  await page.locator('#pick').setInputFiles({
    name: `${secret}.jpg`,
    mimeType: 'image/jpeg',
    buffer: readFileSync('docs-astro/public/demo-data/upload/position.jpg'),
  })
  await expect(page.locator('#outputs a')).toHaveCount(2)
  await page.locator('[name=metadata]').selectOption('basic')
  await expect(page.locator('#written')).toContainText('Demo camera')
  const pending = page.waitForEvent('download')
  await page.locator('#outputs a').first().click()
  const download = await pending
  expect(readFileSync(await download.path()).length).toBeGreaterThan(0)
  await page.locator('#share').click()
  await expect(page.locator('html')).toHaveAttribute('data-copied', origin + route)
  expect(page.url()).toBe(origin + route)
  expect(requests.length).toBeGreaterThan(1)
  for (const request of requests) {
    const url = new URL(request.url)
    expect(request).toMatchObject({ method: 'GET', body: null })
    expect(url.origin).toBe(origin)
    expect(url.search).toBe('')
    expect(url.href).not.toContain(secret)
    if (url.protocol !== 'blob:' && url.pathname !== route)
      expect(url.pathname).toMatch(
        /^\/(?:_astro\/[\w.-]+\.(?:js|css)|demo-data\/upload\/thumbs\/[\w-]+\.webp|(?:assets|fonts)\/[\w./-]+|favicon\.(?:ico|svg))$/,
      )
    expect(url.pathname).not.toMatch(/\/heic-[\w-]+\.js/)
  }
})

// Composite each text color over its ancestors, including translucent labels.
async function contrast(page: Page) {
  return page.locator('#main').evaluate((main) => {
    const rgb = (css: string) => css.match(/[\d.]+/g)?.map(Number) ?? []
    const blend = (fg: number[], bg: number[]) =>
      bg.map((v, i) => v + ((fg[i] ?? v) - v) * (fg[3] ?? 1))
    const light = (color: number[]) =>
      color.reduce((y, v, i) => {
        const c = v / 255
        return (
          y +
          ([0.2126, 0.7152, 0.0722][i] ?? 0) *
            (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
        )
      }, 0.05)
    const failures = new Set<string>()
    for (const el of main.querySelectorAll('*')) {
      if (
        !el.getClientRects().length ||
        !Array.from(el.childNodes).some(
          (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
        )
      )
        continue
      const layers: number[][] = []
      for (let parent: Element | null = el; parent; parent = parent.parentElement) {
        const color = rgb(getComputedStyle(parent).backgroundColor)
        layers.unshift(color)
        if ((color[3] ?? 1) === 1) break
      }
      const bg = layers.reduce((base, over) => blend(over, base), [255, 255, 255])
      const fg = blend(rgb(getComputedStyle(el).color), bg)
      const ratio = light(fg) / light(bg)
      if (Math.max(ratio, 1 / ratio) < 4.5)
        failures.add(
          el.tagName +
            '.' +
            el.className +
            ' ' +
            el.textContent?.trim().slice(0, 22) +
            ' ' +
            Math.max(ratio, 1 / ratio).toFixed(2),
        )
    }
    return [...failures]
  })
}

test('gallery, results, settings, table and code have 4.5 to 1 text contrast', async ({ page }) => {
  await page.goto(route)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t
    }, theme)
    expect.soft(await contrast(page), `${theme} gallery`).toEqual([])
    await page.locator('#pick').setInputFiles({
      name: 'error.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('<html>404</html>'),
    })
    await expect(page.locator('#failure')).toContainText('web page')
    expect.soft(await contrast(page), `${theme} error`).toEqual([])
    await page.locator('[data-id=position]').click()
    await expect(page.locator('#outputs a')).toHaveCount(2)
    await page.locator('#checked summary').click()
    expect.soft(await contrast(page), `${theme} results`).toEqual([])
    await page.locator('#back').click()
  }
})
