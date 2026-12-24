import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { openPsd } from '@purejsimage/psd'
import { inBrowser, pixelHash } from '../../shared/test/browser.ts'

const path = new URL(
  '../../../tests/fixtures/psd/mask-density-layervectormask.psd',
  import.meta.url,
).pathname

test('a File gives the same picture and layers in Chrome', async (t) => {
  const psd = await openPsd(path)
  t.after(() => psd.close())
  const result = await inBrowser(
    t,
    import.meta.dirname,
    `import { openPsd, psdToImage } from '@purejsimage/psd'
    export async function run(file) {
      const psd = await openPsd(file)
      const merged = await pixelHash((await psdToImage(file)).bytes)
      const layer = await pixelHash((await psd.toImage(2)).bytes)
      psd.close()
      const problem = await openPsd('art.psd').catch(({ message }) => message)
      return { layers: psd.layers, merged, layer, problem }
    }`,
    { name: 'art.psd', bytes: await readFile(path) },
  )
  assert.deepEqual(result, {
    layers: psd.layers,
    merged: await pixelHash((await psd.toImage()).bytes),
    layer: await pixelHash((await psd.toImage(2)).bytes),
    problem: 'A browser cannot open a path. Pass a File, Blob, Uint8Array or URL.',
  })
})
