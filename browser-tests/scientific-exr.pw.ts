import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const exr: typeof import('../src/scientific/readers/exr.ts')
declare const sources: typeof import('../src/source.ts')

test('reads an OpenEXR ZIP block from a browser Blob', async ({ page }) => {
  await loadBundles(page, { exr: 'src/scientific/readers/exr.ts', sources: 'src/source.ts' })
  const data = readFileSync('tests/fixtures/exr/3-u4.exr')
  const values = await page.evaluate(async (bytes) => {
    const source = new sources.BlobSource(new Blob([Uint8Array.from(bytes)]))
    const doc = await exr.exrReader.open({ primary: { id: 'exr', source } })
    const ds = await doc.openDataset(doc.datasets[0]?.id ?? '')
    const samples: number[] = []
    for await (const block of ds.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 9,
      y: 0,
      width: 3,
      height: 1,
    })) {
      const pixels = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let i = 0; i < 3; i++) samples.push(pixels.getUint32(i * 4))
    }
    return samples
  }, Array.from(data))
  expect(values).toEqual([3750999993, 4167777770, 0])
})

test('stops when the last OpenEXR read cancels the request', async ({ page }) => {
  await loadBundles(page, { exr: 'src/scientific/readers/exr.ts' })
  const stopped = await page.evaluate(
    async (input) => {
      const bytes = Uint8Array.from(input)
      const control = new AbortController()
      const source = {
        size: bytes.length,
        async read(offset: number, length: number, options?: { signal?: AbortSignal }) {
          if (options?.signal && offset + length === bytes.length) control.abort()
          return bytes.subarray(offset, offset + length)
        },
      }
      const doc = await exr.exrReader.open({ primary: { id: 'exr', source } })
      const ds = await doc.openDataset(doc.datasets[0]?.id ?? '')
      try {
        const blocks = ds.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [{ axisId: 'channel', index: 0 }],
          signal: control.signal,
        })
        await blocks[Symbol.asyncIterator]().next()
        return false
      } catch (error) {
        return control.signal.aborted && error === control.signal.reason
      }
    },
    [...readFileSync('tests/fixtures/exr/rgb.exr')],
  )
  expect(stopped).toBe(true)
})
