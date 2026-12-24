import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { openTiff } from '@purejsimage/tiff'
import { inBrowser, pixelHash } from '../../shared/test/browser.ts'

const path = new URL('pages.tif', import.meta.url).pathname

test('a File gives the same pages in Chrome', async (t) => {
  const tiff = await openTiff(path)
  t.after(() => tiff.close())
  const { bytes, width, height } = await tiff.toImage(1)
  const result = await inBrowser(
    t,
    import.meta.dirname,
    `import { openTiff, tiffToImages } from '@purejsimage/tiff'
    export async function run(file) {
      const tiff = await openTiff(file)
      const { bytes, width, height } = await tiff.toImage(1)
      const { data } = await tiff.values(2, { region: { x: 1, y: 2, width: 3, height: 1 } })
      tiff.close()
      const all = []
      for await (const { image, mimeType } of tiffToImages(file, { format: 'jpeg' })) all.push([image, mimeType])
      const problem = await openTiff('scan.tif').catch(({ message }) => message)
      return { images: tiff.images, width, height, bytes: await pixelHash(bytes), data: [...data], all, problem }
    }`,
    { name: 'pages.tif', bytes: await readFile(path) },
  )
  assert.deepEqual(result, {
    images: tiff.images,
    width,
    height,
    bytes: await pixelHash(bytes),
    data: [8, 16, 24],
    all: [0, 1, 2, 3].map((image) => [image, 'image/jpeg']),
    problem: 'A browser cannot open a path. Pass a File, Blob, Uint8Array or URL.',
  })
})
