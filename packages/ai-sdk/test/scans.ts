import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'
import { scan, words } from '../../shared/test/scan.ts'

// The published core has no reader for scans yet, so this test takes the core of this checkout.
const source = (path: string) => new URL(`../../../src/${path}`, import.meta.url).href
const core = new Map([
  ['purejsimage/browser', source('browser.ts')],
  ['purejsimage/pdf-pages', source('pdf-pages/index.ts')],
])
const hooks = registerHooks({
  resolve: (name, context, next) => next(core.get(name) ?? name, context),
})
after(() => hooks.deregister())
const { imageTools } = await import('@purejsimage/ai-sdk')

test('the host replaces hidden words, and the model learns who read the scan', async () => {
  const file = scan('/F 10 Tf 1 0 0 1 70 30 Tm (Z34) Tj')
  const options = { files: { 'a.pdf': file }, words, hiddenWords: 'replace' } as const
  const { purejsimage_look: look } = imageTools(options)
  assert(look.execute)
  const answer = await look.execute(
    { path: 'a.pdf', find: '23.4' },
    { toolCallId: 'one', messages: [], context: {} },
  )
  assert('text' in answer)
  assert.match(answer.text, /was found once/)
  assert.match(answer.text, /reader 1\.0/)
})
