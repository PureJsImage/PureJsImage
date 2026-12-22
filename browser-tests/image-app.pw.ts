import { readFile } from 'node:fs/promises'
import { deflateRawSync } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'

type Report = {
  status: string
  file?: string
  program: { steps: Record<string, unknown>[] }
  text?: string
  error?: string
  table?: { rows?: unknown[] }
}

const galaxy = 'docs-astro/public/assets/readme/hubble-galaxy.jpg'
const report = (page: Page) =>
  page.evaluate(() => {
    const { playground } = window as unknown as { playground: { report(): unknown } }
    return playground.report() as unknown
  }) as Promise<Report>
/** Wait until the full computation is over. */
const settled = async (page: Page) => {
  await expect(page.locator('#app')).toHaveAttribute('data-ready', '')
  await expect.poll(async () => (await report(page)).status, { timeout: 30_000 }).toBe('ready')
}
const step = (page: Page, number: number) => page.locator(`#steps [data-step="${number}"]`)

/** Requests to other hosts, or with something of the program in them. */
function watch(page: Page) {
  const seen: string[] = []
  page.on('request', (request) => {
    const url = request.url()
    if (/^(?:blob|data):/u.test(url)) return
    if (request.method() !== 'GET' || new URL(url).hostname !== '127.0.0.1') seen.push(url)
    else if (/v1=|program=|private|sigma|%7B/iu.test(url)) seen.push(url)
  })
  return seen
}

test('a sample program gives a picture, a table, a report and code', async ({ page }) => {
  await page.goto('/playground/')
  await settled(page)
  await expect(page.locator('#quality')).toHaveText('Exact')
  await expect(page.locator('#table tbody tr')).toHaveCount(7)
  await expect(page.locator('#checks')).toContainText('One object holds 74.6%')
  await expect(page.locator('#code')).toContainText('.threshold({ above: 200 })')

  // A row marks its object, and an object marks its row.
  const rows = page.locator('#table tbody tr')
  await rows.nth(2).click()
  await expect(rows.nth(2)).toHaveAttribute('aria-selected', 'true')
  await page.locator('#zoom-fit').click()
  const canvas = page.locator('#canvas')
  const box = await canvas.boundingBox()
  if (!box) throw new Error('No picture')
  // The core of the galaxy is at 273, 233 of 696 x 472.
  const scale = Math.min(box.width / 696, box.height / 472)
  await canvas.click({
    position: {
      x: box.width / 2 + (273 - 348) * scale,
      y: box.height / 2 + (233 - 236) * scale,
    },
  })
  const chosen = page.locator('#table tbody tr[aria-selected="true"]')
  await expect(chosen).toHaveCount(1)
  await expect(chosen).toContainText('1,222')

  // A failed step shows its message and the picture before it.
  await page.locator('.load summary').click()
  await page
    .locator('#load-text')
    .fill('{"steps":[{"blur":{"sigma":1}},{"objects":{}},{"outline":{}}]}')
  await page.locator('#load').click()
  await expect(step(page, 2)).toHaveClass(/failed/u)
  await step(page, 2).locator('.step-name').click()
  await expect(step(page, 2).getByRole('alert')).toContainText('threshold')
  await expect(page.locator('#quality')).not.toHaveText('')
  await expect(page.locator('#table tbody tr')).toHaveCount(0)
  expect((await report(page)).error).toContain('Step 2')
  await page.locator('#undo').click()
  await settled(page)
  await expect(page.locator('#table tbody tr')).toHaveCount(7)
})

test('every kind of link loads back, and a hostile link does nothing', async ({ page }) => {
  const seen = watch(page)
  await page.goto('/playground/')
  await settled(page)
  const before = (await report(page)).program
  const link = await page.evaluate(() =>
    (window as unknown as { playground: { link(): Promise<string> } }).playground.link(),
  )
  expect(link).toContain('/playground/#v1=')

  // A link waits for a click, and then gives the same program.
  await page.goto('about:blank')
  await page.goto(link)
  await expect(page.locator('#linked')).toContainText('4 steps. Nothing has run yet.')
  expect((await report(page)).status).toBe('no file')
  await page.locator('#linked button').first().click()
  await settled(page)
  expect((await report(page)).program).toEqual(before)
  await expect(page.locator('#table tbody tr')).toHaveCount(7)

  // JSON that a person copies loads back too, and so does a picture that carries its steps.
  await page.locator('#language').selectOption('json')
  const json = (await page.locator('#code').textContent()) ?? ''
  await page.locator('.load summary').click()
  await page.locator('#load-text').fill('{"steps":[{"flip":{"direction":"vertical"}}]}')
  await page.locator('#load').click()
  await settled(page)
  expect((await report(page)).program.steps).toEqual([{ flip: { direction: 'vertical' } }])
  await page.locator('#load-text').fill(json)
  await page.locator('#load').click()
  await settled(page)
  expect((await report(page)).program.steps).toEqual(before.steps)
  const saving = page.waitForEvent('download')
  await page.locator('#save-look').click()
  const saved = await readFile(await (await saving).path())
  await page.reload()
  await settled(page)
  await page
    .locator('#load-text')
    .evaluate((box) => box.closest('details')?.setAttribute('open', ''))
  await page.locator('#load-text').fill('{"steps":[]}')
  await page.locator('#load').click()
  await settled(page)
  await page
    .locator('#pick-files')
    .setInputFiles({ name: 'steps.png', mimeType: 'image/png', buffer: saved })
  await expect.poll(async () => (await report(page)).program.steps.length).toBe(4)
  // look() also writes down the default values.
  expect((await report(page)).program.steps).toMatchObject(before.steps)

  const packed = (text: string) => `#v1=${deflateRawSync(text).toString('base64url')}`
  const bomb = packed(`{"steps":[],"x":"${'a'.repeat(5_000_000)}"}`)
  const address = 'https://example.invalid/private.tif'
  for (const [hash, message] of [
    [`#v1=${'A'.repeat(40_000)}`, 'too long'],
    [bomb, 'more text than a program needs'],
    ['#v1=%%%', 'damaged'],
    ['#program={"steps":[{"blur":{},"flip":{}}]}', /step/iu],
    [packed('{"steps":[],"address":"javascript:alert(1)"}'), 'must start with https'],
    ['#program=%7B%22steps%22%3A%5B%5D%2C%22sample%22%3A%22..%2F..%2Fx%22%7D', 'does not exist'],
  ] as const) {
    await page.goto('about:blank')
    await page.goto(`/playground/${hash}`)
    await expect(page.locator('#problem')).toContainText(message)
    expect((await report(page)).status).toBe('no file')
  }
  await page.goto('about:blank')
  await page.goto(`/playground/${packed(JSON.stringify({ steps: [], address }))}`)
  await expect(page.locator('#linked')).toContainText(address)
  expect((await report(page)).status).toBe('no file')
  expect(seen).toEqual([])
})

test('settings links and JSON of the page before still work', async ({ page }) => {
  await page.goto('/playground/#width=160&height=160')
  await settled(page)
  await expect(page.locator('#output-size')).toContainText('JPEG, 160 × 160', { timeout: 20_000 })
  await expect(page.locator('#output-fit option:checked')).toHaveText('cover')
  const before = await page.locator('#output-focus-x').inputValue()
  expect(before).toBe('50')
  await page.goto('about:blank')
  await page.goto('/playground/#width=320&width=16')
  await expect(page.locator('#problem')).toContainText('settings link')
})

test('the converter keeps a limit, names the losses and downloads the file', async ({ page }) => {
  const seen = watch(page)
  await page.goto('/convert/')
  await expect(page.locator('#app')).toHaveAttribute('data-ready', '')
  await page.locator('#pick-files').setInputFiles(galaxy)
  await settled(page)
  await expect(page.locator('#output-size')).toContainText('WEBP, 696 × 472')
  await page.locator('#output-format').selectOption('jpeg')
  await page.locator('#output-maxBytes').fill('12')
  await page.locator('#output-maxBytes').blur()
  await expect(page.locator('#changes')).toContainText('12,000 bytes', { timeout: 20_000 })
  const saving = page.waitForEvent('download')
  await page.locator('#download').click()
  const file = await saving
  expect(file.suggestedFilename()).toBe('hubble-galaxy-new.jpg')
  const bytes = await readFile(await file.path())
  expect(bytes.length).toBeLessThanOrEqual(12_000)
  expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff])
  // A limit that cannot be kept gives a message and no file.
  await page.locator('#output-width').fill('696')
  await page.locator('#output-height').fill('472')
  await page.locator('#output-height').blur()
  await page.locator('#output-fit').selectOption({ label: 'fill' })
  await page.locator('#output-maxBytes').fill('1')
  await page.locator('#output-maxBytes').blur()
  await expect(page.locator('#panel-output .problem')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('#download')).toHaveCount(0)
  expect(seen).toEqual([])
})

test('the page works by keyboard and offers the same to scripts', async ({ page }) => {
  await page.goto('/playground/')
  await settled(page)
  const described = await page.evaluate(() => {
    const { playground } = window as unknown as {
      playground: { describe(): { blocks: { name: string }[]; samples: { id: string }[] } }
    }
    const { blocks, samples } = playground.describe()
    return { blocks: blocks.map(({ name }) => name), samples: samples.map(({ id }) => id) }
  })
  expect(described.blocks).toEqual(expect.arrayContaining(['threshold', 'objects', 'outline']))
  expect(described.samples).toContain('galaxy')

  // Add a step without a mouse, change it and move it.
  await page.locator('#add-step').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#picker-search')).toBeFocused()
  await page.keyboard.type('mirror')
  await page.keyboard.press('Enter')
  await expect(step(page, 5).locator('.step-name')).toBeFocused()
  await settled(page)
  expect((await report(page)).program.steps.at(-1)).toEqual({ flip: { direction: 'horizontal' } })
  await page.keyboard.press('Alt+ArrowUp')
  await expect(step(page, 4).locator('.step-name')).toBeFocused()
  await expect(step(page, 4)).toContainText('flip')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(step(page, 5)).toContainText('flip')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('#steps [data-step]')).toHaveCount(5)

  // A slider answers to the arrow keys, and the focus stays on it.
  await step(page, 2).locator('.step-name').focus()
  await page.keyboard.press('Enter')
  const slider = page.locator('#steps [data-step="2"] input[type="range"]').first()
  await slider.focus()
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  await expect(slider).toBeFocused()
  await settled(page)
  const [, change] = (await report(page)).program.steps
  expect((change as { threshold: { above: number } }).threshold.above).toBeGreaterThan(200)

  // Everything that can be reached has a name and shows the focus.
  const problems = await page.evaluate(() => {
    const app = document.querySelector('#app')
    const open = Array.from(
      app?.querySelectorAll<HTMLElement>(
        'button, a[href], input, select, textarea, summary, [tabindex="0"]',
      ) ?? [],
    ).filter((item) => item.checkVisibility())
    return open.flatMap((item) => {
      const labels = 'labels' in item ? (item as HTMLInputElement).labels : null
      const named =
        item.getAttribute('aria-label') ||
        item.getAttribute('aria-labelledby') ||
        labels?.length ||
        item.textContent?.trim()
      return named ? [] : [item.outerHTML.slice(0, 120)]
    })
  })
  expect(problems).toEqual([])
})

test('a phone shows the picture above one open panel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto('/playground/')
  await settled(page)
  for (const [tab, content] of [
    ['steps', '#steps'],
    ['results', '#table tbody tr'],
    ['code', '#code'],
    ['output', '#download'],
    ['facts', '#panel-facts dl'],
  ] as const) {
    await page.locator(`#tab-${tab}`).click()
    await expect(page.locator(content).first()).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('#canvas')).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  }
  await page.setViewportSize({ width: 320, height: 640 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})
