import { readFile } from 'node:fs/promises'
import { deflateRawSync } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'
import { playgroundLink } from '../docs-astro/src/data/docs/playground.ts'

type Report = {
  status: string
  file?: string
  program: { steps: Record<string, unknown>[] }
  text?: string
  error?: string
  table?: { rows?: unknown[] }
}

const galaxy = 'docs-astro/public/assets/readme/hubble-galaxy.jpg'
/** The link of the blog post about version 0.30: count the nuclei of the sample. */
const nucleiLink = playgroundLink({
  sample: 'nuclei',
  steps: [
    { subtractBackground: { size: 128 } },
    { threshold: { above: 'li' } },
    { fillHoles: {} },
    { split: {} },
    { objects: {} },
    { keep: { area: { min: 50 } } },
    { outline: {} },
  ],
})
const report = (page: Page) =>
  page.evaluate(() => {
    const { playground } = window as unknown as { playground: { report(): unknown } }
    return playground.report() as unknown
  }) as Promise<Report>
/** Wait until the worker has loaded. This took over 5 s on a busy CI machine. */
const loaded = (page: Page) =>
  expect(page.locator('#app')).toHaveAttribute('data-ready', '', { timeout: 30_000 })
/** Wait until the full computation is over. */
const settled = async (page: Page) => {
  await loaded(page)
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
  await expect(page.locator('#table tbody tr')).toHaveCount(2)
  // The zoom that the page names is the one that is drawn.
  const drawn = await page
    .locator('#canvas')
    .evaluate((canvas) => Math.min(canvas.clientWidth / 696, canvas.clientHeight / 472))
  await expect(page.locator('#zoom-text')).toHaveText(`${Number((drawn * 100).toPrecision(3))}%`)
  await expect(page.locator('#code')).toContainText('.threshold({ above: 200 })')

  // A row marks its object, and an object marks its row.
  const rows = page.locator('#table tbody tr')
  await rows.nth(1).click()
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true')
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
  await expect(page.locator('#table tbody tr')).toHaveCount(2)
})

test('a click before the script is ready is kept', async ({ page }) => {
  let start = () => {}
  const held = new Promise<void>((resolve) => {
    start = resolve
  })
  await page.route(/\.(?:js|ts)(?:\?|$)/u, async (route) => {
    await held
    await route.continue()
  })
  await page.goto('/tools/image-inspector/', { waitUntil: 'commit' })
  await expect(page.locator('#choose-files')).toBeDisabled()
  const sample = page.locator('[data-sample="hela"]')
  await sample.click()
  await expect(sample).toHaveAttribute('aria-busy', 'true')
  start()
  await settled(page)
  await expect(page.locator('#file-facts')).toContainText('Gwyddion Simple Field')
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  await expect(page.locator('#open')).toBeEnabled()
})

for (const width of [360, 759])
  test(`every button of the start screen can be tapped at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 })
    const covered = (box: string) =>
      page.locator(`${box} :is(button, input, a[href]):visible`).evaluateAll((items) =>
        items.flatMap((item) => {
          item.scrollIntoView({ block: 'center', behavior: 'instant' })
          const { x, y, width, height } = item.getBoundingClientRect()
          const top = document.elementFromPoint(x + width / 2, y + height / 2)
          return item.contains(top) ? [] : [`${item.textContent?.trim() || item.id}: ${top?.id}`]
        }),
      )
    for (const path of ['/convert/', '/tools/image-inspector/', nucleiLink]) {
      await page.goto(path)
      await loaded(page)
      await expect(page.locator('#start')).toBeVisible()
      expect(await covered('#start'), path).toEqual([])
    }
    // The link of the blog post holds the steps. One tap opens the sample and counts.
    await page.locator('#linked button').first().click()
    await settled(page)
    expect((await report(page)).table?.rows).toHaveLength(127)

    await page.goto('/tools/image-inspector/')
    await loaded(page)
    await page.locator('[data-sample]', { hasText: 'Mixed folder' }).click()
    await expect(page.locator('#gallery')).toBeVisible()
    await expect(page.locator('#gallery .cards button').first()).toBeVisible({ timeout: 20_000 })
    expect(await covered('#gallery')).toEqual([])
  })

test('a file that comes before the worker has loaded turns the page on', async ({ page }) => {
  let start = () => {}
  const held = new Promise<void>((resolve) => {
    start = resolve
  })
  // Both messages wait for this file, so the worker gets them at the same moment.
  let asked = false
  await page.route(/\/runtime[^/]*\.(?:js|ts)(?:\?|$)/u, async (route) => {
    asked = true
    await held
    await route.continue()
  })
  await page.goto('/convert/')
  await expect.poll(() => asked).toBe(true)
  await page.locator('#pick-files').setInputFiles(galaxy)
  await expect(page.locator('#wait')).toBeVisible()
  start()
  await settled(page)
  await expect(page.locator('#output-size')).toContainText('WEBP, 696 × 472')
  await expect(page.locator('#open')).toBeEnabled()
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
  await expect(page.locator('#linked')).toContainText('5 steps. Nothing has run yet.')
  expect((await report(page)).status).toBe('no file')
  await page.locator('#linked button').first().click()
  await settled(page)
  expect((await report(page)).program).toEqual(before)
  await expect(page.locator('#table tbody tr')).toHaveCount(2)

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
  await expect.poll(async () => (await report(page)).program.steps.length).toBe(5)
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
  await loaded(page)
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

test('a limit typed while the format changes is kept', async ({ page }) => {
  await page.goto('/convert/')
  await page.locator('#pick-files').setInputFiles(galaxy)
  await settled(page)
  await expect(page.locator('#output-size')).toContainText('WEBP, 696 × 472')
  await page.locator('#output-format').selectOption('jpeg')
  await page.locator('#output-maxBytes').fill('12')
  await expect(page.locator('#output-size')).toContainText('JPEG')
  await expect(page.locator('#output-maxBytes')).toHaveValue('12')
  await page.locator('#output-maxBytes').blur()
  await expect(page.locator('#changes')).toContainText('12,000 bytes', { timeout: 20_000 })
  await expect(page.locator('#output-quality')).toBeVisible()

  // Leaving a box in a form that was drawn again must not convert the file once more.
  await page.locator('#output-maxBytes').fill('')
  await page.locator('#output-format').selectOption('webp')
  await expect(page.locator('#output-size')).toContainText('WEBP')
  // Safari on a Mac does not focus a box when it is clicked.
  await page.locator('#output-lossless').focus()
  await page.keyboard.press('Space')
  await expect(page.locator('#output-lossless')).toBeChecked()
  await expect(page.locator('#changes')).toContainText('Nothing is lost', { timeout: 20_000 })
  const kept = await page.evaluate(() => {
    const box = document.querySelector<HTMLInputElement>('#output-lossless')
    if (document.activeElement !== box) return 'no focus'
    box?.blur()
    return document.querySelector('#download') ? 'kept' : 'gone'
  })
  expect(kept).toBe('kept')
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
  await expect(step(page, 6).locator('.step-name')).toBeFocused()
  await settled(page)
  expect((await report(page)).program.steps.at(-1)).toEqual({ flip: { direction: 'horizontal' } })
  await page.keyboard.press('Alt+ArrowUp')
  await expect(step(page, 5).locator('.step-name')).toBeFocused()
  await expect(step(page, 5)).toContainText('flip')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(step(page, 6)).toContainText('flip')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('#steps [data-step]')).toHaveCount(6)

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

test('the inspector reads values, asks for a missing file and lists a folder', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (request) => requests.push(new URL(request.url()).pathname))
  await page.goto('/tools/image-inspector/')
  await loaded(page)
  const science = 'docs-astro/public/demo-data/scientific'
  await page.locator('#pick-files').setInputFiles(`${science}/hela/hela-z.gsf`)
  await settled(page)
  const facts = page.locator('#panel-facts')
  await expect(facts).toContainText('Gwyddion Simple Field')
  await expect(facts).toContainText('25 × 25 µm')
  await facts.getByRole('button', { name: 'Read a value' }).click()
  await page.getByLabel('X of point A').fill('144')
  await page.getByLabel('X of point A').press('Tab')
  await expect(page.getByLabel('Y of point A')).toBeFocused()
  await page.getByLabel('Y of point A').fill('81')
  await page.getByLabel('Y of point A').press('Tab')
  await expect(page.locator('#reading-0')).toHaveText('1366.132 nm')
  await expect(page.locator('#point-0-y')).toHaveValue('81')
  await facts.getByRole('button', { name: 'Add point B' }).click()
  await expect(page.locator('#difference')).toContainText('nm')
  await facts.locator('.json summary').click()
  await expect(page.locator('#inspection')).toContainText('purejsimage/gsf')

  // A header alone names the file that it needs. Both together open, one band at a time.
  await page.locator('#pick-files').setInputFiles(`${science}/apple/square.hdr`)
  await expect(facts.locator('.notice')).toBeVisible()
  await page.locator('#pick-more').setInputFiles(`${science}/apple/square.bin`)
  await settled(page)
  await expect(facts).toContainText('square.hdr, square.bin')
  await facts.getByRole('button', { name: 'Read a value' }).click()
  await page.getByLabel('X of point A').fill('8')
  await page.getByLabel('X of point A').press('Tab')
  await page.getByLabel('Y of point A').fill('12')
  await page.getByLabel('Y of point A').press('Tab')
  const band = page.locator('#steps input[type="number"]').first()
  await band.fill('78')
  await band.press('Tab')
  await settled(page)
  await expect(page.locator('#reading-0')).toHaveText('3.973908')
  await page.locator('#tab-code').click()
  await page.locator('#language').selectOption('command')
  await expect(page.locator('#code')).toContainText('channel=78')

  // Files that belong to different images become a list.
  expect(requests.filter((path) => /square|hela-z/u.test(path))).toEqual([])
  await page.locator('#open').click()
  await page.locator('[data-sample]', { hasText: 'Mixed folder' }).click()
  await expect(page.locator('#gallery .cards button')).toHaveCount(5, { timeout: 30_000 })
  await expect(page.locator('#gallery')).toContainText('4 ready · 1 needs attention')
  await page.locator('#gallery .cards button', { hasText: 'dendrites' }).click()
  await settled(page)
  await expect(page.locator('#file-facts')).toContainText('Leica LIF')
})

test('the demonstrations run, and a map over HTTP loads only what is on the screen', async ({
  page,
}) => {
  await page.goto('/playground/')
  await settled(page)
  const run = async (sample: string) => {
    await page.evaluate(
      (id) => document.querySelector<HTMLElement>(`[data-sample="${id}"]`)?.click(),
      sample,
    )
    await settled(page)
    return report(page)
  }
  expect((await run('nuclei')).text).toContain('matched 123, missed 14, extra 4')
  expect((await run('heights')).table?.rows).toHaveLength(5)
  expect((await run('vegetation')).error).toBeUndefined()
  await expect(page.locator('#quality')).toHaveText('Exact')

  // Each part counts once: both workers read the start of the file.
  const parts = new Map<string, number>()
  page.on('response', (response) => {
    if (!response.url().endsWith('/satellite.tif')) return
    expect(response.status()).toBe(206)
    const range = response.headers()['content-range'] ?? ''
    const [, from = '0', to = '0'] = /^bytes (\d+)-(\d+)\//u.exec(range) ?? []
    parts.set(range, Number(to) - Number(from) + 1)
  })
  const bytes = () => [...parts.values()].reduce((sum, part) => sum + part, 0)
  expect((await run('satellite')).error).toBeUndefined()
  await expect(page.locator('#quality')).toContainText('Preview')
  const first = bytes()
  expect(first).toBeGreaterThan(0)
  expect(first).toBeLessThan(2_000_000)
  await page.locator('#zoom-one').click()
  await expect(page.locator('#quality')).toHaveText('Exact', { timeout: 30_000 })
  await expect.poll(bytes).toBeGreaterThan(first)
  expect(bytes()).toBeLessThan(3_900_000)
})

test('the resize page has the app and keeps its text', async ({ page }) => {
  await page.goto('/resize-image-nodejs/#file')
  await settled(page)
  await expect(page.locator('main h1')).toHaveCount(1)
  await expect(page.locator('main h1')).toContainText('Resize a JPEG in Node.js')
  await expect(page.locator('#output-size')).toContainText('JPEG, 320 × 213', { timeout: 20_000 })
  await page.locator('#output-width').fill('200')
  await page.locator('#output-width').blur()
  await expect(page.locator('#output-size')).toContainText('200 × 133', { timeout: 20_000 })
  expect(page.url()).toContain('#file')
  await page.locator('#tab-code').click()
  await expect(page.locator('#code')).toContainText('width: 200')
  // The wheel scrolls the page, and zooms once the picture has the focus.
  const before = await page.locator('#zoom-text').textContent()
  await page.locator('#canvas').scrollIntoViewIfNeeded()
  await page.locator('#canvas').hover()
  await page.mouse.wheel(0, 40)
  expect(await page.locator('#zoom-text').textContent()).toBe(before)
})

const packed = 'tests/fixtures/values/packed.nc'

test('a point shows kelvin or the stored count, and the code follows it', async ({ page }) => {
  await page.goto('/tools/image-inspector/')
  await loaded(page)
  await page.locator('#pick-files').setInputFiles(packed)
  await settled(page)
  await page.getByRole('button', { name: 'Read a value' }).click()
  for (const [axis, value] of [
    ['x', '7'],
    ['y', '9'],
  ] as const) {
    const box = page.locator(`#point-0-${axis}`)
    await box.fill(value)
    await box.press('Tab')
  }
  await expect(page.locator('#reading-0')).toHaveText('289.045 K')
  await expect(page.locator('#legend')).toBeVisible()
  await expect(page.locator('#legend')).toContainText('K')
  await page.locator('#tab-code').click()
  await page.locator('#language').selectOption('node')
  await expect(page.locator('#code')).toContainText('a.described')
  await page.locator('#open-stored').focus()
  await page.locator('#open-stored').selectOption('stored')
  await settled(page)
  await expect(page.locator('#reading-0')).toHaveText('-191')
  await expect(page.locator('#legend')).not.toContainText('K')
  await expect(page.locator('#code')).toContainText('a.value')
  await page.locator('#language').selectOption('command')
  await expect(page.locator('#code')).toContainText('--point 7,9')
  await expect(page.locator('#code')).not.toContainText('--stored')
})

test('dataset names stay in the list after a change', async ({ page }) => {
  await page.goto('/tools/image-inspector/')
  await loaded(page)
  await page
    .locator('#pick-files')
    .setInputFiles('tests/fixtures/scientific-containers/camera.flir.jpg')
  await settled(page)
  const dataset = page.locator('#open-dataset')
  await expect(dataset).toContainText('thermal')
  await dataset.selectOption('1')
  await settled(page)
  await expect(dataset).toContainText('thermal')
  await expect(dataset.locator('option:checked')).toContainText('preview')
  await expect(page.locator('#file-facts')).toContainText('8 × 6')
})

test('OME files use the selected values and a name the command understands', async ({ page }) => {
  await page.goto('/convert/')
  await loaded(page)
  await page.locator('#pick-files').setInputFiles(packed)
  await settled(page)
  const formats = page.locator('#output-format')
  await expect(formats).toContainText('OME-Zarr')
  for (const [format, ending, signature] of [
    ['ome-tiff', 'ome.tif', [73, 73]],
    ['ome-zarr', 'zarr.zip', [80, 75]],
  ] as const) {
    await formats.selectOption(format)
    await expect(page.locator('#download')).toHaveAttribute('download', `packed-new.${ending}`)
    const saved = page.waitForEvent('download')
    await page.locator('#download').click()
    const data = await readFile(await (await saved).path())
    expect([...data.subarray(0, 2)]).toEqual(signature)
    await page.locator('#tab-code').click()
    await page.locator('#language').selectOption('command')
    await expect(page.locator('#code')).toContainText(`result.${ending}`)
    await page.locator('#tab-output').click()
  }
})

test('the projection in the docs runs on the named channel of the Leica stack', async ({
  page,
}) => {
  await page.goto('/docs/blocks/')
  await page.locator('#project a.open').click()
  await page.locator('#linked button').first().click()
  await settled(page)
  expect((await report(page)).error).toBeUndefined()
  await expect(page.locator('#quality')).toHaveText('Exact')
})

test('changing the value scale on the Code tab replaces the download', async ({ page }) => {
  await page.goto('/convert/')
  await loaded(page)
  await page.locator('#pick-files').setInputFiles(packed)
  await settled(page)
  await page.locator('#output-format').selectOption('ome-tiff')
  const download = page.locator('#download')
  await expect(download).toHaveAttribute('download', 'packed-new.ome.tif')
  const data = async () => {
    const saved = page.waitForEvent('download')
    await download.click()
    return (await readFile(await (await saved).path())).toString('latin1')
  }
  expect(await data()).toContain('Type="float"')
  await page.locator('#tab-code').click()
  await page.locator('#open-stored').selectOption('stored')
  await settled(page)
  await page.locator('#tab-output').click()
  await expect(download).toHaveAttribute('download', 'packed-new.ome.tif')
  expect(await data()).toContain('Type="int16"')
})

test('the controls for rotate, sharpen and matchColor edit the program on a grid', async ({
  page,
}) => {
  await page.goto('/tools/image-inspector/')
  await loaded(page)
  await page.locator('#pick-files').setInputFiles(packed)
  await settled(page)
  const add = async (name: string) => {
    await page.locator('#add-step').press('Enter')
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
    await settled(page)
  }
  await add('rotate')
  await page.locator('#step-1-degrees').fill('180')
  await page.locator('#step-1-degrees').press('Tab')
  await add('sharpen')
  await page.locator('#step-2-amount').fill('0.7')
  await page.locator('#step-2-amount').press('Tab')
  await add('matchColor')
  await page.locator('#step-3-with').selectOption({ label: 'The opened image' })
  await settled(page)
  const result = await report(page)
  expect(result.error).toBeUndefined()
  expect(result.program.steps).toEqual([
    { rotate: { degrees: 180 } },
    { sharpen: { sigma: 1.5, amount: 0.7 } },
    { matchColor: { with: 'source' } },
  ])
  await page.locator('#tab-output').click()
  await page.locator('#output-format').selectOption('ome-zarr')
  await expect(page.locator('#download')).toHaveAttribute('download', 'packed-new.zarr.zip')
  await page.locator('#tab-code').click()
  await page.locator('#language').selectOption('node')
  await expect(page.locator('#code')).toContainText('.matchColor(')
  await page.locator('#language').selectOption('command')
  await expect(page.locator('#code')).toContainText('--out picture=picture.zarr.zip')
})

test('the image choices name the measurement and its flags', async ({ page }) => {
  await page.goto('/tools/image-inspector/')
  await loaded(page)
  await page.locator('#pick-files').setInputFiles('tests/fixtures/datasets/product.nc')
  await settled(page)
  const list = page.locator('#open-dataset')
  await expect(list.locator('option')).toHaveCount(2)
  await expect(list.locator('option:checked')).toContainText('temperature')
  await expect(list.locator('option:checked')).toContainText('K')
  await expect(page.locator('#quality')).toHaveText('Exact')
  await list.selectOption('0')
  await settled(page)
  await expect(list.locator('option:checked')).toContainText('flags')
  await expect(page.locator('#quality')).toHaveText('Exact')
  expect((await report(page)).program).toMatchObject({
    open: { dataset: 0, axes: ['axis1', 'axis0'] },
  })
})
