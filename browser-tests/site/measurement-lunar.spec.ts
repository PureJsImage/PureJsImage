import { expect, test } from '@playwright/test'

test('opening Apollo from practice keeps the sample on reload and respects the map link', async ({
  page,
}) => {
  await page.goto('/scientific/eds/?sample=practice')
  const open = page.getByRole('button', { name: 'Open Apollo sample' })
  await open.click()
  await expect(page).toHaveURL('/scientific/eds/?sample=lunar')
  await page.reload()
  await expect(page.locator('#lunar-sum')).toContainText('13,040 counts')

  await page.getByRole('link', { name: 'Practice on a complete map' }).click()
  await page.reload()
  await expect(open).toBeVisible()
  await expect(page.locator('#lunar-image')).toBeHidden()
  await open.click()
  await expect(page).toHaveURL('/scientific/eds/?sample=lunar')
  await expect(page.locator('#lunar-image')).toBeVisible()
})

test('leaving during an Apollo load cancels it and restoring the page opens the sample', async ({
  page,
}) => {
  await page.goto('/scientific/eds/?sample=practice#workbench')
  const open = page.getByRole('button', { name: 'Open Apollo sample' })
  await expect(open).toBeVisible()
  // Leave in the same task, before the worker can return even a cached sample.
  await open.evaluate((button) => {
    if (!(button instanceof HTMLButtonElement)) throw new Error('Missing sample button')
    button.click()
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  })
  await expect(page.locator('#lunar-status')).toContainText('Stopped')
  await expect(page.locator('#lunar-cancel')).toBeHidden()
  await expect(page.locator('#lunar-retry')).toBeVisible()
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await expect(page.locator('#lunar-sum')).toContainText('13,040 counts')
})
