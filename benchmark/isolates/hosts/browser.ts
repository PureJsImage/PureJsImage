import assert from 'node:assert/strict'
import { chromium, firefox, webkit } from '@playwright/test'
import { record } from '../result.ts'
import { digest, failure, split, type Trial, timing } from './result.ts'

function decode(value: unknown) {
  assert(record(value) && Array.isArray(value.pictures))
  const pictures = value.pictures.map((text: unknown) => {
    assert(typeof text === 'string')
    return Buffer.from(text, 'base64')
  })
  return { answer: value.answer, pictures }
}

// Supply the prepared module and fixture locally. Keep Playwright out of the job clock.
export async function browserTrial(
  trial: Trial,
  mode: 'chromium-page' | 'chromium-worker' | 'firefox' | 'webkit',
) {
  const browser = await (mode === 'firefox'
    ? firefox.launch()
    : mode === 'webkit'
      ? webkit.launch()
      : chromium.launch({ channel: 'chrome', chromiumSandbox: true }))
  try {
    const page = await browser.newPage()
    const origin = 'http://127.0.0.1'
    await page.route('**/*', (route) => {
      switch (route.request().url()) {
        case `${origin}/`:
          return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
        case `${origin}/worker.js`:
          return route.fulfill({ contentType: 'text/javascript', body: '' })
        case `${origin}/job.mjs`:
          return route.fulfill({ contentType: 'text/javascript', body: trial.code })
        case `${origin}/input`:
          return route.fulfill({
            contentType: 'application/octet-stream',
            body: Buffer.from(trial.input),
          })
        default:
          return route.abort()
      }
    })
    await page.goto(origin)
    const worker = mode === 'chromium-worker' ? page.waitForEvent('worker') : undefined
    if (worker)
      await page.evaluate(() => {
        Object.assign(globalThis, { jobWorker: new Worker('/worker.js', { type: 'module' }) })
      })
    const target: { evaluate<T>(fn: () => Promise<T>): Promise<T> } = worker ? await worker : page
    const loadMs = await target.evaluate(async () => {
      const input = new Uint8Array(await (await fetch('/input')).arrayBuffer())
      const url = '/job.mjs'
      const start = performance.now()
      const job: unknown = await import(url)
      const ms = performance.now() - start
      if (!job || typeof job !== 'object' || !('run' in job) || typeof job.run !== 'function')
        throw Error('Missing run export')
      function encode(value: unknown) {
        if (!value || typeof value !== 'object' || !('answer' in value))
          throw Error('Missing answer')
        const pictures = 'pictures' in value ? value.pictures : []
        if (!Array.isArray(pictures)) throw Error('Missing pictures')
        return {
          answer: value.answer,
          pictures: pictures.map((bytes: unknown) => {
            if (!(bytes instanceof Uint8Array)) throw Error('Missing picture bytes')
            let text = ''
            for (let offset = 0; offset < bytes.length; offset += 8192)
              text += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
            return btoa(text)
          }),
        }
      }
      Object.assign(globalThis, { runJob: job.run, input, encode })
      return ms
    })
    const checks: string[] = []
    const times: number[] = []
    for (let i = 0; i < trial.calls; i++) {
      const result = await target.evaluate(async () => {
        const run: unknown = Reflect.get(globalThis, 'runJob')
        if (typeof run !== 'function') throw Error('Missing job')
        const input: unknown = Reflect.get(globalThis, 'input')
        const start = performance.now()
        let value: unknown
        try {
          value = await run(input)
        } catch (error) {
          // Playwright drops custom fields when it transports a thrown Error.
          if (error instanceof Error && 'code' in error && typeof error.code === 'string')
            return { error: { code: error.code, message: error.message } }
          throw error
        }
        const ms = performance.now() - start
        const encode: unknown = Reflect.get(globalThis, 'encode')
        if (typeof encode !== 'function') throw Error('Missing encoder')
        const encoded: unknown = encode(value)
        return { ms, encoded }
      })
      if (result.error) return failure(result.error)
      times.push(result.ms)
      checks.push(digest(trial.job, decode(result.encoded)))
    }
    const result = {
      timing: timing(loadMs, times),
      memory: { processPeakRssBytes: null, guestSampleBytes: null },
      checks,
      versions: { [browser.browserType().name()]: browser.version() },
    }
    // The same steps as above, each in its own round trip through Playwright.
    return await split(trial, result, {
      input: () =>
        target.evaluate(async () => {
          const input = new Uint8Array(await (await fetch('/input')).arrayBuffer())
          Object.assign(globalThis, { input })
        }),
      run: () =>
        target.evaluate(async () => {
          const run: unknown = Reflect.get(globalThis, 'runJob')
          if (typeof run !== 'function') throw Error('Missing job')
          const value: unknown = await run(Reflect.get(globalThis, 'input'))
          Object.assign(globalThis, { value })
        }),
      output: async () =>
        decode(
          await target.evaluate(async () => {
            const encode: unknown = Reflect.get(globalThis, 'encode')
            if (typeof encode !== 'function') throw Error('Missing encoder')
            const encoded: unknown = encode(Reflect.get(globalThis, 'value'))
            return encoded
          }),
        ),
    })
  } finally {
    await browser.close()
  }
}
