import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'
import { Bash } from 'just-bash'
import { scan, words } from '../../shared/test/scan.ts'

// The published core has no reader for scans yet, so this test takes the command of this checkout.
const command = new URL('../../../src/command/index.ts', import.meta.url).href
const hooks = registerHooks({
  resolve: (name, context, next) => next(name === 'purejsimage/command' ? command : name, context),
})
after(() => hooks.deregister())
const { purejsimage } = await import('@purejsimage/just-bash')

test('only the host chooses a reader for text and cite', async () => {
  const options = { words, limits: {} }
  const bash = new Bash({
    cwd: '/work',
    files: { '/work/a.pdf': scan() },
    customCommands: [purejsimage(options)],
  })
  const text = await bash.exec('purejsimage text a.pdf')
  assert.match(text.stdout, /23\.4/, text.stderr)
  const cite = await bash.exec('purejsimage cite a.pdf --find 23.4')
  assert.equal(cite.exitCode, 0, cite.stderr)
  assert.match(cite.stdout, /reader 1\.0/)
  const refused = await bash.exec('purejsimage text a.pdf --words tesseract')
  assert.equal(refused.exitCode, 1)
  assert.match(refused.stderr, /There is no --words here/)
})
