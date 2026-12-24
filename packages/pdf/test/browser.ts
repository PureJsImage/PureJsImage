import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { openPdf } from '@purejsimage/pdf'
import { inBrowser, pixelHash } from '../../shared/test/browser.ts'

const path = new URL('../../../docs-astro/public/demo-data/app/pdf/sample.pdf', import.meta.url)
  .pathname

test('a File gives the same picture and places in Chrome', async (t) => {
  const pdf = await openPdf(path)
  t.after(() => pdf.close())
  const image = await pdf.toImage(1, { width: 300 })
  const { places } = await pdf.find('Whirlpool Galaxy', { width: 300 })
  assert.equal(places.length > 0, true)
  const result = await inBrowser(
    t,
    import.meta.dirname,
    `import { openPdf, pdfToImages } from '@purejsimage/pdf'
    export async function run(file) {
      const pdf = await openPdf(file)
      const image = await pdf.toImage(1, { width: 300 })
      const { places } = await pdf.find('Whirlpool Galaxy', { width: 300 })
      pdf.close()
      const pages = []
      for await (const { page, width, height } of pdfToImages(file, { width: 60, format: 'webp' }))
        pages.push([page, width, height])
      const problem = await openPdf('report.pdf').catch(({ message }) => message)
      return { ...image, bytes: await pixelHash(image.bytes), places, pages, problem }
    }`,
    { name: 'sample.pdf', bytes: await readFile(path) },
  )
  assert.deepEqual(result, {
    ...image,
    bytes: await pixelHash(image.bytes),
    places,
    pages: [
      [1, 60, 78],
      [2, 60, 78],
    ],
    problem: 'A browser cannot open a path. Pass a File, Blob, Uint8Array or URL.',
  })
})
