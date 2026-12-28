import type { Page } from '@playwright/test'

declare global {
  interface Window {
    answerHeldSample?: (status?: number) => Promise<void>
  }
}

/**
 * Hold the first request that the page makes for a sample, so that a test decides what comes
 * first, the sample or the file of the user. Call this before `page.goto`. The returned function
 * answers the request, with the real sample or with an error status, and returns when the page
 * has had time to read the answer.
 */
export const holdSample = async (
  page: Page,
  path: string,
): Promise<(status?: number) => Promise<void>> => {
  await page.addInitScript((held) => {
    const send = window.fetch.bind(window)
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href)
      if (url.pathname !== held || window.answerHeldSample) return send(input, init)
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
        window.answerHeldSample = async (status) => {
          resolve(status === undefined ? await send(url) : new Response(null, { status }))
          // The page asked for its copy first. When this one is here, the page has its own.
          await (await send(url)).arrayBuffer()
          await new Promise((next) => setTimeout(next, 50))
        }
      })
    }
  }, path)
  return async (status) => {
    await page.waitForFunction(() => window.answerHeldSample)
    await page.evaluate((code) => window.answerHeldSample?.(code), status)
  }
}
