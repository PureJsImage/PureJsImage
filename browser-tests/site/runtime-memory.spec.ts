import { expect, test } from '@playwright/test'
import { readResult, schema } from '../../benchmark/isolates/result.ts'

const path = '/benchmarks/memory/'

test('shows four local tasks and the Lambda jobs even with scripting disabled', async ({
  browser,
}) => {
  const page = await browser.newPage({ javaScriptEnabled: false })
  await page.goto(path)
  await expect(page.getByRole('table')).toHaveCount(5)
  await expect(page.locator('[data-task] table')).toHaveCount(4)
  const lambda = page.getByRole('table', { name: 'On AWS Lambda' })
  await expect(lambda.locator('tbody tr')).toHaveCount(11)
  await expect(lambda.getByRole('columnheader', { name: /Warm ms/ })).toHaveCount(3)
  const cite = page.getByRole('table', { name: 'PDF citation' })
  await expect(cite.locator('caption')).toContainText('Warm combines all later calls across trials')
  await expect(cite).toContainText('Peak RSS')
  await expect(cite).toContainText('Passed')
  await expect(page.locator('main')).not.toContainText('pilot')
  for (const table of await page.getByRole('table').all()) {
    for (const column of await table.getByRole('columnheader').all()) {
      const index = await column.evaluate((cell) =>
        cell instanceof HTMLTableCellElement ? cell.cellIndex : -1,
      )
      if (index < 2) continue
      const cells = await table.locator(`tbody td:nth-child(${index + 1})`).allTextContents()
      expect(cells.some((text) => !text.includes('Not measured'))).toBe(true)
    }
  }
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
  const sample = page.getByRole('button', { name: /Peak RSS [0-9]/ }).first()
  await sample.press('Enter')
  const detail = page.getByRole('dialog')
  await expect(detail).toContainText(/reading/)
  await expect(detail).toContainText('High water mark')
  await expect(detail).toContainText('npm run bench:isolates -- --jobs')
  await expect(detail).toContainText('--trials')
  await expect(detail.locator('#command')).not.toContainText('--out')
  await page.keyboard.press('Escape')
  await expect(sample).toBeFocused()
  await expect(page.locator('#agent')).toContainText('The host sends')
  await page.getByLabel('Fixed binding').check()
  await expect(page.locator('#agent')).toBeHidden()
  await expect(page.locator('#binding')).toContainText('The host keeps')
  await expect(page.locator('#binding')).toContainText('Guest memory sample')
  await expect(page.locator('#binding')).toContainText('Host memory sample')
  await expect(page.locator('#citation img')).toHaveJSProperty('naturalWidth', 279)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('downloads per-pass values and matches only comparable local rows', async ({
  page,
  request,
}) => {
  await page.goto(path)
  const json = await request.get(`${path}results.json`)
  const csv = await request.get(`${path}results.csv`)
  const result = readResult(await json.json())
  expect((await csv.text()).trim().split(/\r?\n/)).toHaveLength(result.rows.length + 1)
  const recorded = result.rows.find(
    (row) =>
      row.job === 'cite' &&
      row.pass === 'time' &&
      row.status === 'ok' &&
      row.memory?.processPeakRssBytes != null,
  )
  if (!recorded) throw Error('Missing timing pass')
  const local = page.locator('#local-run')
  // The page has one picture that loads late. Load it before counting requests.
  const picture = page.getByAltText('Crop of the report row')
  await picture.scrollIntoViewIfNeeded()
  await expect(picture).toHaveJSProperty('complete', true)
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))
  const rows = [
    recorded,
    { ...recorded, settings: { calls: 999 } },
    { ...recorded, status: 'refused', reason: 'Over budget' },
    { ...recorded, status: 'untested', reason: '<img src="bad">' },
    { ...recorded, trial: -1 },
  ]
  await local.setInputFiles({
    name: 'local.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schema, configuration: { planned: 6 }, rows })),
  })
  await expect(page.locator('#import-status')).toContainText(
    'Incomplete run. The file has 5 of 6 planned rows.',
  )
  await expect(page.locator('#import-status')).toContainText('Loaded 4 rows. Skipped 1')
  expect(new URL(page.url()).hash).toBe('')
  const body = page.locator('#local-body')
  await expect(body).toContainText('⊘ Refused')
  await expect(body).toContainText('? Untested')
  await expect(body.locator('img')).toHaveCount(0)
  await expect(page.locator('#local-head')).not.toContainText('Managed')
  await expect(page.locator('#local-note')).toContainText('Not measured')
  const readings = body.getByRole('button', { name: /Peak RSS [0-9]/ })
  await expect(readings).toHaveCount(2)
  await readings.first().click()
  await expect(page.locator('#matched')).toContainText('Matching recorded')
  await expect(page.locator('#matched')).toContainText(
    'ignores engine versions and machine details',
  )
  await page.getByRole('button', { name: 'Close' }).click()
  await readings.last().click()
  await expect(page.locator('#matched')).toContainText('No matching')
  await page.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(page.locator('#local-results')).toBeHidden()
  await expect(page.locator('#task')).toBeFocused()
  expect(requests.map((url) => new URL(url).pathname)).toEqual([`${path}results.json`])
})

test('rejects invalid or oversized local files without losing the recorded run', async ({
  page,
}) => {
  await page.goto(path)
  const input = page.locator('#local-run')
  for (const [text, message] of [
    ['{', 'Invalid JSON'],
    ['{}', 'with rows'],
    [JSON.stringify({ schema, configuration: { planned: 2 }, rows: [] }), 'Incomplete run'],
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

test('shows both samples together and keeps limits and missing capabilities distinct', async ({
  page,
  request,
}) => {
  const source = readResult(await (await request.get(`${path}results.json`)).json()).rows.find(
    (row) => row.status === 'ok',
  )
  if (!source?.memory || !source.settings) throw Error('Expected a checked row.')
  const row = {
    ...source,
    memory: { ...source.memory, guestSampleBytes: 1048576, hostSampleBytes: 2097152 },
  }
  const rows = [
    row,
    {
      ...row,
      status: 'missing-capability',
      settings: { ...source.settings, limitMB: 16 },
      reason: 'No streams',
    },
  ]
  await page.goto(path)
  await page.locator('#local-run').setInputFiles({
    name: 'samples.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schema, rows })),
  })
  const table = page.locator('#local-results')
  await expect(table).toContainText('16 MB')
  await expect(table).toContainText('! Missing capability')
  await expect(table.getByRole('row').last()).toContainText('· Not measured')
  await table.getByRole('button', { name: /Guest memory 1.00/ }).press('Enter')
  await expect(page.locator('#pair')).toContainText('Guest · 1.00 / Host · 2.00')
})

test('recognizes smoke runs and keeps the selected local trial available offline', async ({
  page,
  request,
}) => {
  const { rows } = readResult(await (await request.get(`${path}results.json`)).json())
  const source = rows.find(
    (row) =>
      row.job === 'thumbnail' && row.status === 'ok' && row.memory?.processPeakRssBytes != null,
  )
  if (!source?.settings || !source.memory) throw Error('Missing thumbnail')
  const sample = {
    ...source,
    memory: { ...source.memory, guestSampleBytes: null, hostSampleBytes: null },
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(path)
  const load = (records: unknown[]) =>
    page.locator('#local-run').setInputFiles({
      name: 'run.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({ schema, configuration: { planned: records.length }, rows: records }),
      ),
    })
  await load([{ ...sample, job: 'empty' }])
  await expect(page.locator('#import-status')).toContainText(
    'npm run bench:isolates -- --jobs thumbnail',
  )
  await load([sample])
  await expect(page.locator('#import-status')).toHaveText('Loaded 1 row.')
  expect(new URL(page.url()).hash).toBe('#thumbnail')
  await load([
    { ...sample, job: 'cite' },
    { ...sample, mode: 'node', timing: { loadMs: 1, firstMs: 2, warmMs: [3] } },
    { ...sample, mode: 'cgroup', settings: { ...sample.settings, limitMB: 128 } },
    {
      ...sample,
      mode: 'isolated-vm',
      status: 'failed',
      reason: 'Allocation failed',
      settings: { ...sample.settings, limitMB: 16 },
    },
  ])
  const table = page.locator('#local-results')
  await expect(table).toContainText('128 MiB')
  await expect(table).toContainText('isolated-vm (16 MB)')
  await expect(table).toContainText('Allocation failed')
  await expect(page.locator('#task')).toHaveValue('thumbnail')
  expect(new URL(page.url()).hash).toBe('#thumbnail')
  await page.route('**/results.json', (r) => r.fulfill({ status: 503, body: '' }))
  await table.getByRole('button', { name: /Node.js, one file Warm/ }).focus()
  await page.keyboard.press('Tab')
  const peak = table.getByRole('button', { name: /cgroup .*Peak RSS [0-9]/ })
  await expect(peak).toBeFocused()
  await expect
    .poll(() =>
      peak.evaluate((button) => {
        const { left, top, width, height } = button.getBoundingClientRect()
        return document.elementFromPoint(left + width / 2, top + height / 2) === button
      }),
    )
    .toBe(true)
  await page.keyboard.press('Enter')
  await expect(page.locator('#scope')).toContainText('shared pages')
  await expect(page.locator('#range')).toContainText('MiB')
  await expect(page.locator('#matched')).toContainText('Recorded comparison unavailable')
})
