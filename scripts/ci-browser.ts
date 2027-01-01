// Browser specs get this `test` while CI records them. It lists what each spec requested and ran.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { type BrowserContext, test as base } from '@playwright/test'
import { closure, entries, mark, need } from './ci-bundles.ts'
import { trace } from './ci-playwright.ts'

export * from '@playwright/test'

const reads = (name: string) => {
  for (const file of closure(name)) {
    // A bundle of the built package needs the sources of its files.
    if (file.startsWith('.tmp/package/')) trace?.read(file)
    else trace?.add(file)
  }
}
function request(address: string) {
  const { hostname, pathname } = new URL(address, 'http://127.0.0.1')
  if (hostname !== '127.0.0.1') return
  const path = decodeURIComponent(pathname)
  reads(`request:${path.endsWith('/') ? `${path}index.html` : path}`)
  reads(`part:${basename(path)}`)
  // Without this file the server answers 404 or the test sends its own answer.
  trace?.add(`docs-astro/public${path}`)
}
function watch(context: BrowserContext) {
  context.on('request', (event) => request(event.url()))
  context.on('page', (page) => page.on('worker', (worker) => request(worker.url())))
  context.on('console', (message) => {
    if (message.text().startsWith(mark)) reads(message.text().slice(mark.length))
  })
}
// Some specs open more contexts, or ask the server without a page.
function wrap(target: object, name: string, before: (args: unknown[]) => void, after = false) {
  const type: object = Object.getPrototypeOf(target)
  const original: unknown = Reflect.get(type, name)
  if (typeof original !== 'function') throw new Error(`Playwright has no ${name}()`)
  Reflect.set(type, name, async function (this: unknown, ...args: unknown[]) {
    if (!after) before(args)
    const result: unknown = await Reflect.apply(original, this, args)
    if (after) before([result])
    return result
  })
}
let ms = 0
let started = false
const spec = new URL(import.meta.url).searchParams.get('spec') ?? ''
export const test = base.extend<{ record: undefined }, { spec: string }>({
  // Playwright starts a new process when a worker option changes. So each process has one spec.
  spec: [spec, { scope: 'worker', option: true }],
  record: [
    async ({ browser, context }, use) => {
      const start = performance.now()
      if (!started) {
        started = true
        const server: [string, string[]][] = JSON.parse(
          readFileSync(`${process.env.PJI_RECORD}-server.json`, 'utf8'),
        )
        for (const [name, files] of server) need(name, files)
        const open = ([context]: unknown[]) => watch(context as BrowserContext)
        wrap(browser, 'newContext', open, true)
        wrap(browser.browserType(), 'launchPersistentContext', open, true)
        wrap(context.request, 'fetch', ([address]) => request(String(address)))
      }
      watch(context)
      await use(undefined)
      for (const entry of entries) reads(entry)
      ms += performance.now() - start
      trace?.save(Math.ceil(ms))
    },
    { auto: true },
  ],
})
