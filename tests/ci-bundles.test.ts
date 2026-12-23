import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { build, closure, mark } from '../scripts/ci-bundles.ts'

let dir = ''
const name = (file: string) => relative(process.cwd(), join(dir, file))
const bundle = (splitting: boolean) =>
  build({
    absWorkingDir: dir,
    entryPoints: ['page.ts'],
    bundle: true,
    format: 'esm',
    outdir: 'out',
    splitting,
    write: false,
  })
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'check-bundles-'))
  writeFileSync(
    join(dir, 'page.ts'),
    `import { photo } from './photo.ts'
    export const open = (pdf: boolean) => (pdf ? import('./pdf.ts') : photo)`,
  )
  writeFileSync(join(dir, 'photo.ts'), 'export const photo = 1')
  writeFileSync(join(dir, 'pdf.ts'), `import { font } from './font.ts'\nexport const page = font`)
  writeFileSync(join(dir, 'font.ts'), 'export const font = 2')
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('names a lazy part of a bundle only when it runs', async () => {
  vi.stubEnv('PJI_BROWSER', 'chromium')
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
  const code = (await bundle(false)).outputFiles?.[0]?.text ?? ''
  const { open } = await import(`data:text/javascript,${encodeURIComponent(code)}`)
  open(false)
  expect(debug).not.toHaveBeenCalled()
  expect(closure(name('page.ts'))).toEqual([name('page.ts'), name('photo.ts')])
  await open(true)
  expect(debug.mock.calls).toEqual([[mark + name('pdf.ts')]])
  expect(closure(name('pdf.ts'))).toEqual([name('pdf.ts'), name('font.ts')])
})

it('keeps the bytes of a split bundle and maps each part', async () => {
  vi.stubEnv('PJI_BROWSER', undefined)
  const plain = (await bundle(true)).outputFiles?.map((file) => file.text)
  vi.stubEnv('PJI_BROWSER', 'chromium')
  const files = (await bundle(true)).outputFiles ?? []
  expect(files.map((file) => file.text)).toEqual(plain)
  const part = files.map((file) => file.path).find((path) => path.includes('/pdf-')) ?? ''
  expect(closure(`part:${part.slice(part.lastIndexOf('/') + 1)}`)).toEqual([
    name('pdf.ts'),
    name('font.ts'),
  ])
})
