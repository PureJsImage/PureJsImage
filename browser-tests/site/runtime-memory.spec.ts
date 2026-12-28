import { expect, test } from '@playwright/test'
import { readResult, schema } from '../../benchmark/isolates/result.ts'

const path = '/benchmarks/memory/'

test('shows the four tasks and the measured scopes even with scripting disabled', async ({
  browser,
}) => {
  const page = await browser.newPage({ javaScriptEnabled: false })
  await page.goto(path)
  await expect(page.getByRole('table')).toHaveCount(4)
  const cite = page.getByRole('table', { name: 'PDF citation' })
  await expect(cite.getByRole('row').filter({ hasText: 'binding' })).toContainText(/0\.77\s*23\.30/)
  await expect(cite).toContainText('Missing capability')
  await expect(page.locator('#citation')).toContainText('23.4 dBm')
  await page.close()
})

test('selects a task, inspects a measurement, and switches recorded citation designs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(path)
  await page.getByRole('combobox', { name: 'Task' }).selectOption('thumbnail')
  await expect(page.getByRole('table', { name: 'JPEG thumbnail' })).toBeVisible()
  const sample = page.getByRole('button', { name: 'binding Guest 0.80' })
  await sample.press('Enter')
  const detail = page.getByRole('dialog')
  await expect(detail).toContainText('3 readings')
  await expect(detail).toContainText('backing storage')
  await expect(detail).toContainText('Host · 6.79')
  await expect(detail).toContainText('--jobs thumbnail --modes binding --trials 3 --calls 3')
  await page.keyboard.press('Escape')
  await expect(sample).toBeFocused()
  await expect(page.locator('#agent')).toContainText('The host sends')
  await page.getByLabel('Fixed binding').check()
  await expect(page.locator('#agent')).toBeHidden()
  await expect(page.locator('#binding')).toContainText('The host keeps')
  await expect(page.locator('#binding')).toContainText('Guest sample')
  await expect(page.locator('#binding')).toContainText('Host sample')
  await expect(page.locator('#citation img')).toHaveJSProperty('naturalWidth', 279)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('downloads per-pass values and matches only comparable local rows', async ({
  page,
  request,
}) => {
  await page.goto(path)
  const json = await request.get(`${path}example.json`)
  const csv = await request.get(`${path}example.csv`)
  const result = readResult(await json.json())
  expect((await csv.text()).trim().split(/\r?\n/)).toHaveLength(result.rows.length + 1)
  const pilot = result.rows.find(
    (row) => row.job === 'cite' && row.mode === 'binding' && row.pass === 'memory',
  )
  if (!pilot) throw Error('Missing example')
  const local = page.locator('#local-run')
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))
  const rows = [
    pilot,
    { ...pilot, settings: { calls: 10 } },
    { ...pilot, status: 'refused', reason: 'Over budget' },
    { ...pilot, status: 'untested', reason: '<img src="bad">' },
    { ...pilot, trial: -1 },
  ]
  await local.setInputFiles({
    name: 'local.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schema, rows })),
  })
  await expect(page.locator('#import-status')).toContainText('Loaded 4 rows. Skipped 1')
  const body = page.locator('#local-body')
  await expect(body).toContainText('⊘ Refused')
  await expect(body).toContainText('? Untested')
  await expect(body.locator('img')).toHaveCount(0)
  const readings = body.getByRole('button', { name: 'binding Guest 0.77' })
  await expect(readings).toHaveCount(2)
  await readings.first().click()
  await expect(page.locator('#matched')).toContainText('Matching pilot')
  await page.getByRole('button', { name: 'Close' }).click()
  await readings.last().click()
  await expect(page.locator('#matched')).toContainText('No matching')
  await page.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(page.locator('#local-results')).toBeHidden()
  await expect(page.locator('#task')).toBeFocused()
  expect(requests).toEqual([])
})

test('rejects invalid or oversized local files without losing the example', async ({ page }) => {
  await page.goto(path)
  const input = page.locator('#local-run')
  for (const [text, message] of [
    ['{', 'Invalid JSON'],
    ['{}', 'with rows'],
    ['{"schema":"other","rows":[]}', 'version 1'],
    [' '.repeat(2097153), '2 MiB'],
  ] as const) {
    await input.setInputFiles({
      name: 'invalid.json',
      mimeType: 'application/json',
      buffer: Buffer.from(text),
    })
    await expect(page.locator('#import-status')).toContainText(message)
    await expect(page.getByRole('table', { name: 'PDF citation' })).toBeVisible()
  }
})
