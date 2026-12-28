import { expect, test } from '@playwright/test'
import { selectDirectory } from './directory-input.ts'

test('a folder reaches the page when Playwright misses the input event', async ({ page }) => {
  await page.setContent('<input type="file" webkitdirectory multiple>')
  const input = page.locator('input')
  await input.evaluate((node) => {
    if (!(node instanceof HTMLInputElement)) throw new Error('Missing input')
    // This is what happens when the event of the browser comes before the listener.
    window.addEventListener(
      'input',
      (event) => {
        if (event.isTrusted) event.stopImmediatePropagation()
      },
      { capture: true },
    )
    let changes = 0
    node.onchange = () => {
      changes += 1
      document.title = `${changes} change, ${node.files?.length} files`
      node.value = ''
    }
  })
  await selectDirectory(input, 'tests/fixtures/measurement-v1/raman-reference')
  await expect(page).toHaveTitle('1 change, 7 files')
})
