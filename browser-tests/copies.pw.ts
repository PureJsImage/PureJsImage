declare const library: typeof import('../src/browser.ts')

import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { figureCrop } from '../tests/helpers/copy-figure.ts'
import { sheet } from '../tests/helpers/cutout.ts'
import { maskedScan } from '../tests/helpers/pdf-ink.ts'
import { stackTiff } from '../tests/helpers/stack-tiff.ts'

async function load(page: Page) {
  const { outputFiles } = await build({
    entryPoints: ['src/browser.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'library',
    platform: 'browser',
    write: false,
  })
  const address = 'https://copies.test/'
  await page.route(address, (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto(address)
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
}

test.beforeEach(({ page }) => load(page))

test('reuses a byte index for selected files and removes a missing copy', async ({
  browserName,
  page: windowed,
  playwright,
}, info) => {
  // WebKit has no private storage without a profile on disk.
  const context =
    browserName === 'webkit' &&
    (await playwright.webkit.launchPersistentContext(info.outputPath('profile')))
  const page = context ? await context.newPage() : windowed
  if (context) await load(page)
  const image = encodeGsf({ width: 3, height: 2, values: [0, 1, 2, 3, 4, 5] })
  const result = await page.evaluate(async (bytes) => {
    const files = ['a.gsf', 'b.gsf'].map((name) => new File([Uint8Array.from(bytes)], name))
    const first = await library.findCopies(files)
    const next = await library.findCopies(files.slice(1), { index: first.index })
    const { sheet } = await library.findCopies(files, { index: first.index, sheet: true })
    const root = await navigator.storage.getDirectory()
    const index = await root.getFileHandle('pictures.idx', { create: true })
    await library.findCopies(files.slice(0, 1), { index })
    await library.findCopies(files, { index })
    const saved = await library.findCopies(files, { index, of: files[0] ?? new Uint8Array() })
    return {
      places: saved.places.map((p) =>
        p.picture.file instanceof File ? p.picture.file.name : null,
      ),
      reusedFromDisk: saved.reused,
      warned: saved.notes.some((message) => message.includes('fresh index')),
      files: first.groups[0]?.names,
      sheet: [sheet?.width, sheet?.height, sheet?.mimeType],
      foundBy: first.links[0]?.foundBy,
      reused: next.reused,
      groups: next.groups,
    }
  }, Array.from(image))
  if (context) await context.close()
  expect(result).toEqual({
    places: ['a.gsf', 'b.gsf'],
    reusedFromDisk: 2,
    warned: true,
    files: ['a.gsf', 'b.gsf'],
    sheet: [434, 250, 'image/png'],
    foundBy: 'bytes',
    reused: 1,
    groups: [],
  })
})

test('zooms into a figure through the returned browser address', async ({ page }) => {
  const { paper, crop } = await figureCrop()
  const result = await page.evaluate(
    async ({ bytes, of }) => {
      const file = new File([Uint8Array.from(bytes)], 'paper.pdf')
      const { index } = await library.findCopies([file])
      const { places } = await library.findCopies([file], { of: Uint8Array.from(of), index })
      const first = places[0]
      if (!first) throw Error('Missing figure')
      const view = await library.openView(first.picture, { maxEdge: 128 })
      const part = await view.zoom(first.box)
      await view.close()
      return { region: part.region, bytes: Array.from(part.bytes) }
    },
    { bytes: Array.from(paper), of: Array.from(crop) },
  )
  expect(result.region).toEqual({ x: 19, y: 16, width: 128, height: 112 })
  const pixels = await sharp(Uint8Array.from(result.bytes)).raw().toBuffer()
  expect(pixels.equals(await sharp(crop).raw().toBuffer())).toBe(true)
})

test('rejects invalid file selections even when reusing an index', async ({ page }) => {
  const image = encodeGsf({ width: 3, height: 2, values: [0, 1, 2, 3, 4, 5] })
  const result = await page.evaluate(async (bytes) => {
    const of = new File([Uint8Array.from(bytes)], 'a.gsf')
    const { index } = await library.findCopies([of])
    const errors = []
    for (const files of [[null], ['a.gsf']]) {
      try {
        await Reflect.apply(library.findCopies, undefined, [files, { index, of }])
      } catch (error) {
        errors.push(error instanceof library.ImageError ? error.code : String(error))
      }
    }
    return errors
  }, Array.from(image))
  expect(result).toEqual(['INVALID_INPUT', 'INVALID_INPUT'])
})

test('checks a page with a JPEG 2000 ink layer from a saved index', async ({ page }) => {
  const { file, of } = maskedScan(true)
  const result = await page.evaluate(
    async ({ bytes, clip }) => {
      const scan = new File([Uint8Array.from(bytes)], 'scan.pdf')
      const { index } = await library.findCopies([scan])
      const { places, reused } = await library.findCopies([scan], {
        index,
        of: Uint8Array.from(clip),
      })
      return { page: places[0]?.picture.page, same: places[0]?.same, reused }
    },
    { bytes: Array.from(new Uint8Array(await file.arrayBuffer())), clip: Array.from(of) },
  )
  expect(result).toEqual({ page: 1, same: 1, reused: 1 })
})

test('places a small cutout without a general warning when grouping', async ({ page }) => {
  const { part, page: paper } = await sheet('#7ca1d1', 1)
  const result = await page.evaluate(
    async ([a, b]) => {
      const original = Uint8Array.from(a ?? [])
      const whole = Uint8Array.from(b ?? [])
      const found = await library.locate(original, { in: whole })
      const { notes } = await library.findCopies([original, whole])
      return { center: found.answer === 'yes' ? found.toWhole(72, 122) : undefined, notes }
    },
    [Array.from(part), Array.from(paper)],
  )
  expect(result.center?.x).toBeCloseTo(158, 0)
  expect(result.center?.y).toBeCloseTo(240, 0)
  expect(result.notes.join(' ')).not.toContain('Groups can miss')
})

test('searches frames beyond the animation limit in a TIFF stack', async ({ page }) => {
  const stack = stackTiff(1500, 8, (i, data) => data.fill(i))
  const result = await page.evaluate(async (bytes) => {
    const file = new File([Uint8Array.from(bytes)], 'stack.tif')
    const report = await library.findCopies([file], { maxEntriesPerFile: 2 })
    return report.files.map(({ picture }) => picture.frame)
  }, Array.from(stack))
  expect(result).toEqual([0, 1])
})
