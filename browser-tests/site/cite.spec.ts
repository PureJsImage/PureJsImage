import { spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type BrowserContext, expect, type Page, test } from '@playwright/test'

const demo = resolve('docs-astro/public/demo-data/app')
const report = `${demo}/cite/fans-1.pdf`
const newer = `${demo}/cite/fans-2.pdf`
const sample = `${demo}/cite/fans-citation.json`
const json = await readFile(sample, 'utf8')
const linkTo = (citation: unknown) =>
  `/cite/#citation=${encodeURIComponent(JSON.stringify(citation))}`

const title = (page: Page) => page.locator('#verdict-title')
const parts = (page: Page) => page.locator('#parts button')
const marks = (page: Page) => page.locator('.part')
const open = (page: Page, ...files: string[]) => page.locator('#files').setInputFiles(files)
async function find(page: Page, value: string, near = '') {
  await page.getByLabel('Find', { exact: true }).fill(value)
  await page.getByLabel('Near').fill(near)
  await page.getByLabel('Near').press('Enter')
}
const tokens = async (page: Page) =>
  Number((await page.locator('#own-tokens').innerText()).split(' ')[0]?.replaceAll(',', ''))
/** The whole page is drawn, and nothing runs any more. */
async function settled(page: Page) {
  await expect(page.locator('#sheet')).not.toHaveClass(/stale/u)
  await expect(page.locator('#working')).toBeHidden()
}
/** How far a mark is from being inside of the visible part of the page. */
const outside = (page: Page, mark: string) =>
  page.evaluate((mark) => {
    const stage = document.querySelector('#stage')?.getBoundingClientRect()
    const box = document.querySelector(mark)?.getBoundingClientRect()
    if (!stage || !box) return Number.NaN
    return Math.max(0, stage.left - box.left, box.right - stage.right, stage.top - box.top)
  }, mark)
async function drag(page: Page, from: readonly [number, number], to: readonly [number, number]) {
  await page.locator('#sheet').scrollIntoViewIfNeeded()
  const box = await page.locator('#sheet').boundingBox()
  if (!box) throw new Error('No page to drag on')
  const at = ([x, y]: readonly [number, number]) =>
    [box.x + x * box.width, box.y + y * box.height] as const
  await page.mouse.move(...at(from))
  await page.mouse.down()
  await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]))
  await page.mouse.move(...at(to))
  await page.mouse.up()
}
/** Run the commands that the page shows, beside the document. Give the citation that they leave. */
async function inTerminal(page: Page, saved?: string) {
  const folder = await mkdtemp(join(tmpdir(), 'cite-page-'))
  const citation = join(folder, 'fans-1-citation.json')
  try {
    await copyFile(report, join(folder, 'fans-1.pdf'))
    if (saved) await writeFile(citation, saved)
    const cli = `'${process.execPath}' '${resolve('src/analysis/measurements/cli.ts')}'`
    const shown = (await page.locator('#command').textContent()) ?? ''
    const { status, stderr } = spawnSync(
      'sh',
      ['-e', '-c', shown.replaceAll('npx purejsimage', cli)],
      { cwd: folder, encoding: 'utf8', timeout: 30_000 },
    )
    // The last command opens the citation again. 0 says that the place is the same.
    expect(status, stderr).toBe(0)
    return JSON.parse(await readFile(citation, 'utf8'))
  } finally {
    await rm(folder, { recursive: true })
  }
}
const shownCitation = async (page: Page) =>
  JSON.parse((await page.locator('#shown-json').textContent()) ?? '')
/** Everything that leaves the page or its worker. */
function watch(context: BrowserContext) {
  const sent: { readonly method: string; readonly url: string; readonly body: number }[] = []
  context.on('request', (request) =>
    sent.push({
      method: request.method(),
      url: request.url(),
      body: request.postDataBuffer()?.length ?? 0,
    }),
  )
  return sent
}

test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => {
    // WebKit reports each request that a site refuses this way, also when the page handles it.
    if (!error.message.includes('closed.example')) throw error
  })
})

test('says whether a document still says the same @smoke', async ({ page }) => {
  await page.goto('/cite/')
  await page.getByRole('button', { name: 'Check a citation' }).click()
  await expect(title(page)).toHaveText('The same')
  // The example keeps the version that made it, so a newer one names it.
  await expect(page.locator('#reason')).toHaveText(
    /^The file, the words and the pixels are the same(?: as with purejsimage [\d.]+)?\.$/u,
  )
  await expect(page.locator('#facts li')).toHaveText([
    'The same file',
    'The same words',
    'The same pixels',
  ])
  await expect(page.locator('#picture')).toHaveAttribute('alt', /Page 2 of fans-1\.pdf/u)
  expect(await tokens(page)).toBeLessThan(200)
  await expect(page.locator('#whole-tokens')).toHaveText('1,496 tokens')
  await expect(parts(page)).toHaveText([
    /The value\s*23\.4/u,
    /Row label\s*High/u,
    /Whole row\s*High 15\.2 44\.7 23\.4/u,
    /Column heading\s*Power \(W\)/u,
    /Title\s*Table 1\. Air flow/u,
    /Group\s*Fan A, 25 cm/u,
  ])
  await expect(marks(page)).toHaveCount(6)
  await settled(page)

  await page.getByRole('button', { name: 'Check it in a newer file' }).click()
  await expect(title(page)).toHaveText('Different')
  await expect(page.locator('#reason')).toContainText('says "24.1" there')
  await expect(page.locator('#extra')).toContainText('You opened fans-2.pdf with 31,807 bytes')
  await expect(parts(page).first()).toContainText('The citation says 23.4')
})

test('checks each citation of a list and shows the worst answer @smoke', async ({
  page,
}, testInfo) => {
  const good = JSON.parse(json)
  const list = testInfo.outputPath('list.json')
  await writeFile(list, JSON.stringify([good, { ...good, find: '32.4' }, good]))
  await page.goto('/cite/')
  await open(page, report, list)
  await expect(title(page)).toHaveText('Different')
  await expect(page.locator('#reason')).toContainText('is for "32.4"')
  const places = page.locator('#places-list button')
  await expect(places).toHaveText([
    /^The same: Page 2, row “High”/u,
    /^Different: Page 2, row “High”/u,
    /^The same: Page 2, row “High”/u,
  ])
  await expect(places.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await places.first().click()
  await expect(title(page)).toHaveText('The same')
  await expect(places.nth(1)).toContainText('Different')
})

test('shows a part larger, also its left end @smoke', async ({ page }) => {
  await page.goto('/cite/')
  await page.getByRole('button', { name: 'Check a citation' }).click()
  await expect(marks(page)).toHaveCount(6)
  await settled(page)
  for (const [index, mark] of [
    [0, '.part.place'],
    [1, '.part.label'],
  ] as const) {
    await parts(page).nth(index).focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('#zoom')).toHaveText('3×')
    await expect(page.locator(mark)).toHaveClass(/now/u)
    expect(await outside(page, mark)).toBe(0)
  }
  // The mark itself does the same.
  await page.locator('#smaller').click()
  await page.locator('.part.heading').click()
  await expect(parts(page).nth(3)).toHaveAttribute('aria-pressed', 'true')
  expect(await outside(page, '.part.heading')).toBe(0)
})

test('lets a person choose when a value stands twice @smoke', async ({ page }) => {
  await page.goto('/cite/')
  await page.getByRole('button', { name: 'Find a value' }).click()
  await expect(title(page)).toHaveText('Not sure')
  const places = page.locator('#places-list button')
  await expect(places).toHaveText([
    'Page 2, row “High”, in “Fan A, 25 cm”, under “Power (W)”',
    'Page 2, row “Medium”, in “Fan B, 30 cm”, under “Power (W)”',
  ])
  await places.nth(1).click()
  await expect(title(page)).toHaveText('Chosen')
  await expect(page.locator('#reason')).toContainText('row “Medium”, in “Fan B, 30 cm”')
  await expect(parts(page).nth(1)).toContainText('Medium')
  await expect(page.locator('#shown-json')).toContainText('"Medium"')

  await find(page, '23.4', 'fan A high power')
  await expect(title(page)).toHaveText('Found')
  await expect(page.locator('#reason')).toContainText('in the row "High"')

  await find(page, '99.9')
  await expect(title(page)).toHaveText('Not found')
  await expect(page.locator('#evidence')).toBeHidden()
  await expect(marks(page)).toHaveCount(0)
})

test('answers with the value of a row and a heading @smoke', async ({ page }) => {
  await page.goto('/cite/')
  const row = page.getByLabel('Row', { exact: true })
  const heading = page.getByLabel('Heading', { exact: true })
  const near = page.getByLabel('Near')
  await expect(row).toBeHidden()
  await page.getByRole('button', { name: 'Ask by row and heading' }).click()
  await expect(title(page)).toHaveText('Found: 23.4 W')
  await expect(page.locator('#reason')).toContainText('in the row "High" under "Power (W)"')
  await expect(page.locator('#picture')).toHaveAttribute('alt', /Page 2 of fans-1\.pdf/u)
  await expect(parts(page).first()).toHaveText(/The value\s*23\.4/u)
  // The form shows the question, and only the fields that belong to it.
  await expect(page.getByLabel('Find', { exact: true })).toBeHidden()
  await expect(row).toHaveValue('High')
  await settled(page)

  await page.getByText('Do this in a terminal').click()
  await expect(page.locator('#command-names')).toBeVisible()
  await expect(page.locator('#command')).toContainText(
    "cite './fans-1.pdf' --row 'High' --heading 'Power (W)' --near 'Fan A' --max-tokens 512",
  )
  // The command keeps a list of names, because it takes several.
  const { row: rows, heading: headings, ...made } = await shownCitation(page)
  expect(await inTerminal(page)).toEqual({ ...made, row: [rows], heading: [headings] })

  // Without the group, two cells fit. The page picks none.
  await near.fill('')
  await near.press('Enter')
  await expect(title(page)).toHaveText('Not sure')
  const places = page.locator('#places-list button')
  await expect(places).toHaveText([
    /^23\.4 W: Page 2, row “High”/u,
    /^31\.7 W: Page 2, row “High”/u,
  ])
  await places.nth(1).click()
  await expect(title(page)).toHaveText('Chosen: 31.7 W')

  await row.fill('Fan A, 25 cm')
  await row.press('Enter')
  await expect(title(page)).toHaveText('The cell is empty')
  await expect(page.locator('#verdict')).toHaveAttribute('data-tone', 'unclear')
  await row.fill('Turbo')
  await row.press('Enter')
  await expect(title(page)).toHaveText('Not found')
  await expect(page.locator('#reason')).toContainText('The rows are "Low", "Medium", "High"')

  await row.fill('')
  await heading.fill('')
  await heading.press('Enter')
  await expect(page.locator('#message')).toHaveText(
    'Type the name of a row, of a heading, or of both.',
  )
  await expect(row).toBeFocused()
  await page.getByLabel('By value').check()
  await expect(row).toBeHidden()
  await find(page, '23.4', 'fan A high power')
  await expect(title(page)).toHaveText('Found')
})

test('shows commands that give the citation of the page @smoke', async ({ page }) => {
  const command = page.locator('#command')
  const first = page.locator('#command-json')
  const again = "npx purejsimage cite './fans-1-citation.json' './fans-1.pdf'"
  await page.goto('/cite/')
  await page.getByRole('button', { name: 'Find a value' }).click()
  await expect(title(page)).toHaveText('Not sure')
  await page.getByText('Do this in a terminal').click()
  // The search alone finds two places and picks none, so the file of the page is needed.
  await expect(command).toHaveText(again)
  await expect(first).toBeVisible()
  await page.locator('#places-list button').nth(1).click()
  await expect(page.locator('#shown-json')).toContainText('"Medium"')
  await expect(command).toHaveText(again)
  await inTerminal(page, JSON.stringify(await shownCitation(page)))

  await page.locator('#only').fill('2')
  await find(page, '23.4', 'fan A high power')
  await expect(title(page)).toHaveText('Found')
  await page.getByLabel('Estimated for').selectOption('gpt')
  const search =
    "npx purejsimage cite './fans-1.pdf' --find '23.4' --near 'fan A high power' --page 2 --for gpt"
  await expect(command).toHaveText(
    `${search} --max-tokens 512 --output './fans-1-citation.png' ${again}`,
  )
  await expect(first).toBeHidden()
  // Words that wait in the form are not the search that gave this place.
  await page.getByLabel('Near').fill('something else')
  await page.getByLabel('Estimated for').selectOption('claude')
  await expect(command).toHaveText(
    `${search.replace(' --for gpt', '')} --max-tokens 512 --output './fans-1-citation.png' ${again}`,
  )
  expect(await inTerminal(page)).toEqual(await shownCitation(page))

  await page.getByRole('button', { name: 'Check a citation' }).click()
  await expect(title(page)).toHaveText('The same')
  await expect(command).toHaveText(again)
  await expect(first).toBeVisible()
})

test('makes the picture smaller with the slider @smoke', async ({ page }) => {
  await page.goto('/cite/')
  await page.getByRole('button', { name: 'Check a citation' }).click()
  await expect(title(page)).toHaveText('The same')
  const before = await tokens(page)
  const slider = page.getByRole('slider', { name: /Use at most/u })
  await slider.focus()
  for (let step = 0; step < 9; step++) await page.keyboard.press('ArrowLeft')
  await expect(slider).toHaveAttribute('aria-valuetext', 'At most 24 tokens')
  await expect.poll(() => tokens(page)).toBeLessThanOrEqual(24)
  expect(before).toBeGreaterThan(100)
  await expect(title(page)).toHaveText('The same')
  await page.getByLabel('Estimated for').selectOption('gpt')
  await expect(page.locator('#whole-tokens')).not.toHaveText('1,496 tokens')
})

test('cites a part by drag and by keyboard @smoke', async ({ page }) => {
  await page.goto('/cite/')
  await open(page, report)
  await expect(page.locator('#opened')).toHaveText('fans-1.pdf, 31,142 bytes, 2 pages')
  await settled(page)
  if ((await page.locator('#pick').getAttribute('aria-pressed')) === 'false')
    await page.locator('#pick').click()
  await drag(page, [0.12, 0.33], [0.85, 0.58])
  await expect(title(page)).toHaveText('Cited')
  await expect(parts(page)).toHaveCount(1)
  await expect(parts(page).first()).toContainText('Microphone')
  const drawn = JSON.parse((await page.locator('#shown-json').textContent()) ?? '')
  const [{ x, y, width, height }] = drawn.regions
  for (const [real, wanted] of [
    [x / drawn.size.width, 0.12],
    [y / drawn.size.height, 0.33],
    [width / drawn.size.width, 0.73],
    [height / drawn.size.height, 0.25],
  ] as const)
    expect(Math.abs(real - wanted)).toBeLessThan(0.01)

  await page.locator('#by-numbers summary').click()
  await page.getByLabel('Top').fill('8')
  await page.getByLabel('Height').fill('4')
  await page.getByLabel('Height').press('Enter')
  await expect(parts(page).first()).toContainText('Two desk fans at three speeds')
  await page.getByLabel('Width').fill('0')
  await page.getByLabel('Width').press('Enter')
  await expect(page.locator('#message')).toContainText('must be above 0')
})

test('a link names the document that it needs @smoke', async ({ page, context }) => {
  await page.goto('/cite/')
  await open(page, report, sample)
  await expect(title(page)).toHaveText('The same')
  await expect(page.locator('#shown-json')).toContainText('23.4')
  // Firefox and WebKit have no permission to copy here, so take the text that the page offers.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('denied')) },
    })
  })
  await page.getByRole('button', { name: 'Copy link', exact: true }).click()
  await expect(page.locator('#kept')).toContainText('did not allow the copy')
  const link = await page.locator('#kept-text').inputValue()
  expect(link).toMatch(/\/cite\/#v1=[\w-]+$/u)

  const other = await context.newPage()
  await other.goto(link)
  await expect(other.locator('#needs-name')).toHaveText('fans-1.pdf')
  await expect(other.locator('#needs-size')).toHaveText('31,142 bytes')
  await expect(other.locator('#needs-hash')).toHaveText(JSON.parse(json).file.sha256)
  await expect(other.locator('#needs-place')).toContainText('row “High”')
  await expect(other.locator('#remote')).toBeHidden()
  await open(other, newer)
  await expect(title(other)).toHaveText('Different')
  await open(other, report)
  await expect(title(other)).toHaveText('The same')
  await expect(other.locator('#needs')).toBeHidden()
})

test('a hostile link stays text and is refused when it is broken @smoke', async ({ page }) => {
  const evil = '<img src=x onerror="document.title=\'owned\'">'
  const citation = JSON.parse(json)
  citation.file.name = evil
  citation.notes = [evil]
  citation.regions[1].text = evil
  await page.goto(linkTo(citation))
  await expect(page.locator('#needs-name')).toHaveText(evil)
  await open(page, report)
  await expect(title(page)).toHaveText('Different')
  // Notes come from the file and never from the link.
  await expect(page.locator('#notes li')).not.toHaveCount(0)
  await expect(page.locator('#notes')).not.toContainText('<img')
  await expect(page.locator('#parts')).toContainText(evil.slice(0, 40))
  await expect(page.locator('.app img[src="x"]')).toHaveCount(0)
  await expect(page).toHaveTitle(/Check a citation/u)

  for (const [hash, words] of [
    ['#v1=%%%', 'link is damaged'],
    [`#citation=${encodeURIComponent('{"citation":1}')}`, 'citation is damaged'],
    [`#v1=${'A'.repeat(33_000)}`, 'too long'],
  ] as const) {
    await page.evaluate((hash) => {
      location.hash = hash
    }, hash)
    await expect(page.locator('#message')).toContainText(words)
  }
  // The value that the citation looked for does not stand at its place.
  await page.goto('/cite/')
  await page.goto(linkTo({ ...JSON.parse(json), find: '32.4' }))
  await open(page, report)
  await expect(title(page)).toHaveText('Different')
  await expect(page.locator('#reason')).toContainText('is for "32.4", and the place says "23.4"')
  await expect(page.locator('#facts')).toContainText('Not what the citation says')
})

test('asks before it loads a document from the web @smoke', async ({ page, context }) => {
  const body = await readFile(report)
  let asked = 0
  await context.route('https://files.example/**', (route) => {
    asked++
    expect(route.request().headers().cookie).toBeUndefined()
    expect(route.request().headers().referer).toBeUndefined()
    return route.fulfill({ body, headers: { 'access-control-allow-origin': '*' } })
  })
  await context.route('https://closed.example/**', (route) =>
    route.fulfill({ body, headers: { 'access-control-allow-origin': 'https://other.example' } }),
  )
  const link = linkTo(JSON.parse(json))
  await page.goto(`${link}&file=${encodeURIComponent('https://files.example/a/fans-1.pdf')}`)
  await expect(page.locator('#remote-address')).toHaveText('https://files.example/a/fans-1.pdf')
  await page.waitForTimeout(500)
  expect(asked).toBe(0)
  await page.getByRole('button', { name: 'Load it from files.example' }).click()
  await expect(title(page)).toHaveText('The same')
  expect(asked).toBe(1)

  // Most sites do not let another page read their files.
  await page.goto('/cite/')
  await page.goto(`${link}&file=${encodeURIComponent('https://closed.example/fans-1.pdf')}`)
  await page.getByRole('button', { name: 'Load it from closed.example' }).click()
  await expect(page.locator('#message')).toContainText('does not let this page read the file')
  await expect(page.locator('#needs')).toBeVisible()
})

test('sends neither the document nor the citation @smoke', async ({ page, context, baseURL }) => {
  const sent = watch(context)
  await page.goto('/cite/')
  await open(page, report, sample)
  await expect(title(page)).toHaveText('The same')
  await settled(page)
  await find(page, '23.4', 'fan B medium')
  await expect(title(page)).toHaveText('Found')
  await page.getByRole('slider', { name: /Use at most/u }).fill('2')
  await expect.poll(() => tokens(page)).toBeLessThanOrEqual(32)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save JSON' }).click()
  const saved = await download
  expect(saved.suggestedFilename()).toBe('fans-1-citation.json')
  expect(JSON.parse(await readFile(await saved.path(), 'utf8')).find).toBe('23.4')

  const web = sent.filter(({ url }) => !/^(?:blob|data):/u.test(url))
  expect(web.length).toBeGreaterThan(3)
  for (const { method, url, body } of web) {
    expect(new URL(url).origin).toBe(baseURL)
    expect(method).toBe('GET')
    expect(body).toBe(0)
    expect(url).not.toMatch(/23\.4|fan(?:s-1|%20B)|citation=|v1=/u)
  }
})

test('cites a part of a picture that is no PDF', async ({ page }) => {
  await page.goto('/cite/')
  await open(page, `${demo}/harbor.png`)
  await settled(page)
  await expect(page.locator('#pager')).toBeHidden()
  await find(page, '742')
  await expect(page.locator('#message')).toContainText('Drag over a part')
  await page.locator('#by-numbers summary').click()
  for (const [name, value] of [
    ['Left', '40'],
    ['Top', '30'],
    ['Width', '20'],
    ['Height', '30'],
  ] as const)
    await page.getByLabel(name).fill(value)
  await page.getByLabel('Height').press('Enter')
  await expect(title(page)).toHaveText('Cited')
  await expect(parts(page).first()).toContainText('No stored words')
  await expect(marks(page)).toHaveCount(1)
})

test('stops, says what is wrong with a file and goes on', async ({ page }) => {
  await page.goto('/cite/')
  await page.locator('#files').setInputFiles({
    name: 'broken.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7 no'),
  })
  await expect(page.locator('#message')).toHaveClass('problem')
  await expect(page.locator('#desk')).toBeHidden()
  await open(page, report, newer)
  await expect(page.locator('#message')).toHaveText(
    'Choose one document and one citation at a time.',
  )
  await page.getByRole('button', { name: 'Find a value' }).click()
  await expect(title(page)).toHaveText('Not sure')
  await settled(page)
  // Stop as soon as the first page starts to draw. The button itself shows only for longer work.
  await page.evaluate(() => {
    const desk = document.querySelector<HTMLElement>('#desk')
    if (!desk) return
    const watcher = new MutationObserver(() => {
      if (desk.hidden) return
      watcher.disconnect()
      document.querySelector<HTMLElement>('#stop')?.click()
    })
    watcher.observe(desk, { attributeFilter: ['hidden'] })
  })
  await open(page, newer)
  await expect(page.locator('#message')).toContainText('Stopped')
  await expect(page.locator('#sheet')).toHaveClass(/stale/u)
  // The same page draws again for the next task.
  await find(page, 'How much air')
  await expect(title(page)).toHaveText('Found')
  await expect(page.locator('#number')).toHaveValue('1')
  await settled(page)
  expect(await outside(page, '.part.place')).toBe(0)
})

for (const scheme of ['light', 'dark'] as const)
  test(`fits a phone in ${scheme}`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      colorScheme: scheme,
      ...(baseURL ? { baseURL } : {}),
    })
    const page = await context.newPage()
    await page.goto('/cite/')
    await page.getByRole('button', { name: 'Check it in a newer file' }).click()
    await expect(title(page)).toHaveText('Different')
    await settled(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    // The value is in view, although the picture is wider than the screen.
    const shot = await page.evaluate(() => {
      const box = document.querySelector('#shot')
      return box ? box.scrollWidth - box.clientWidth - box.scrollLeft : Number.NaN
    })
    expect(shot).toBeLessThan(30)
    await context.close()
  })
