declare const library: typeof import('../src/changes/index.ts')

import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { paper, scene, signed } from '../tests/helpers/changes.ts'

test.beforeEach(async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/changes/index.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'library',
    platform: 'browser',
    write: false,
  })
  const address = 'https://changes.test/'
  await page.route(address, (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto(address)
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
})

const jpeg = async (picture: ReturnType<typeof scene>) =>
  Array.from(await picture.jpeg({ quality: 85 }).toBuffer())

test('compares two lists of selected files and draws the changed ones', async ({ page }) => {
  const old = [await jpeg(scene(1)), await jpeg(await signed(2, '358')), await jpeg(scene(3))]
  const next = [
    await jpeg(scene(1).resize(192)),
    await jpeg(await signed(2, '368')),
    await jpeg(scene(4)),
  ]
  const result = await page.evaluate(
    async (versions) => {
      const [before = [], after = []] = versions.map((files) =>
        files.map((bytes, i) => new File([Uint8Array.from(bytes)], `photo-${i}.jpg`)),
      )
      const report = await library.findChanges(before, after, { sheet: true, pictures: true })
      return {
        kind: report.kind,
        verdicts: report.kind === 'pictures' && report.pictures.map(({ verdict }) => verdict),
        sheet: report.sheet?.mimeType,
        parts: report.parts?.map(({ name }) => name),
      }
    },
    [old, next],
  )
  expect(result).toEqual({
    kind: 'pictures',
    verdicts: ['same', 'edited', 'other'],
    sheet: 'image/png',
    parts: [
      'photo-1.jpg-old.png',
      'photo-1.jpg-new.png',
      'photo-2.jpg-old.png',
      'photo-2.jpg-new.png',
    ],
  })
})

test('compares two PDF files and stops on a signal', async ({ page }) => {
  const versions = ['41.7', '47.1'].map((value) =>
    Array.from(paper([{ lines: [[72, 100, `The pump gives ${value} liters`]] }])),
  )
  const result = await page.evaluate(async (files) => {
    const [old = new Blob(), next = new Blob()] = files.map(
      (bytes) => new Blob([Uint8Array.from(bytes)]),
    )
    const report = await library.findChanges(old, next)
    const stopped = await library.findChanges(old, next, { signal: AbortSignal.abort() }).then(
      () => 'finished',
      (error: unknown) => (error instanceof Error ? error.name : 'unknown'),
    )
    const words = report.kind === 'documents' ? report.words : []
    return { stopped, words: words.map((change) => [change.old?.text, change.new?.text]) }
  }, versions)
  expect(result).toEqual({ stopped: 'AbortError', words: [['41.7', '47.1']] })
})
