import { createRequire, registerHooks } from 'node:module'
import { Bash } from 'just-bash'
import { afterAll, expect, it } from 'vitest'

// The workspaces install the published core. Test the new options against this checkout.
const load = createRequire(import.meta.url)
const { sheet }: typeof import('./helpers/cite.ts') = load('./helpers/cite.ts')
const { readerOf, scanOf }: typeof import('./helpers/scan.ts') = load('./helpers/scan.ts')
const { imageTools }: typeof import('../packages/ai-sdk/index.ts') = load(
  '../packages/ai-sdk/index.ts',
)
const { purejsimage }: typeof import('../packages/just-bash/index.ts') = load(
  '../packages/just-bash/index.ts',
)
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === 'purejsimage/command')
      return next(load.resolve('../src/command/index.ts'), context)
    if (name === 'purejsimage/pdf-pages')
      return next(load.resolve('../src/pdf-pages/index.ts'), context)
    if (name === 'purejsimage/browser') return next(load.resolve('../src/browser.ts'), context)
    return next(name, context)
  },
})
afterAll(() => hooks.deregister())

const page = sheet(
  [
    ['Power', 10, 30],
    ['23.4', 70, 30],
  ],
  '',
  '',
  '120 60',
)
const words = readerOf(page)

it('lets only the host choose a reader for text and cite', async () => {
  const options = { words, limits: {} }
  const bash = new Bash({
    cwd: '/work',
    files: { '/work/a.pdf': await scanOf(page) },
    customCommands: [purejsimage(options)],
  })
  const text = await bash.exec('purejsimage text a.pdf')
  expect(text.stdout, text.stderr).toContain('23.4')
  const cite = await bash.exec('purejsimage cite a.pdf --find 23.4')
  expect(cite.exitCode).toBe(0)
  expect(cite.stdout).toContain('reader 1.0')
  const refused = await bash.exec('purejsimage text a.pdf --words tesseract')
  expect(refused.exitCode).toBe(1)
  expect(refused.stderr).toContain('There is no --words here')
})

it('lets the host replace hidden text in find and tells the model who read the scan', async () => {
  const scan = await scanOf(page, '/F 10 Tf 1 0 0 1 70 30 Tm (Z34) Tj')
  const options = { files: { 'a.pdf': scan }, words, hiddenWords: 'replace' } as const
  const { purejsimage_look: look } = imageTools(options)
  const result = await look.execute?.(
    { path: 'a.pdf', find: '23.4' },
    {
      toolCallId: 'one',
      messages: [],
      context: {},
    },
  )
  expect(result).toMatchObject({ text: expect.stringContaining('was found once') })
  expect(result).toMatchObject({ text: expect.stringContaining('reader 1.0') })
})
