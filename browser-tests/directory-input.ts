import type { ElementHandle, Locator } from '@playwright/test'

/**
 * Give a folder to a file input, as `setInputFiles` does for files.
 *
 * With a folder, Playwright waits for the `input` event of the page, but does not wait until the
 * browser has its listener. On a busy computer the event can come first. Then `setInputFiles`
 * never returns, although the page has the files. Here a listener that is certain to be in place
 * sends the event again after the browser has delivered the files. Pages listen to `change`,
 * which they get once.
 */
export const selectDirectory = async (
  input: Locator | ElementHandle,
  path: string,
): Promise<void> => {
  const element = 'elementHandle' in input ? await input.elementHandle() : input
  if (!element) throw new Error('Missing folder input')
  const repeat = await element.evaluateHandle((node) => {
    let timer: ReturnType<typeof setInterval> | undefined
    node.addEventListener(
      'change',
      () => {
        timer = setInterval(() => node.dispatchEvent(new Event('input')), 50)
      },
      { once: true },
    )
    return { stop: () => clearInterval(timer) }
  })
  await element.setInputFiles(path)
  await repeat.evaluate(({ stop }) => stop())
  await repeat.dispose()
}
