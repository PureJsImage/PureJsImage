import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { openDicom } from '@purejsimage/dicom'
import { inBrowser, pixelHash } from '../../shared/test/browser.ts'

const path = new URL('frames.dcm', import.meta.url).pathname

test('a File gives the same frames and values in Chrome', async (t) => {
  const dicom = await openDicom(path)
  t.after(() => dicom.close())
  const { bytes, notes } = await dicom.toImage(1)
  const result = await inBrowser(
    t,
    import.meta.dirname,
    `import { dicomToImages, openDicom } from '@purejsimage/dicom'
    export async function run(file) {
      const { frames, windows, unit, tags, toImage, values, close } = await openDicom(file)
      const { bytes, notes } = await toImage(1)
      const { data } = await values(1, { region: { x: 0, y: 0, width: 3, height: 1 } })
      close()
      const all = []
      for await (const { frame, mimeType } of dicomToImages(file, { format: 'webp' })) all.push([frame, mimeType])
      const problem = await openDicom('scan.dcm').catch(({ message }) => message)
      return { frames, windows, unit, tags, bytes: await pixelHash(bytes), notes, data: [...data], all, problem }
    }`,
    { name: 'scan.dcm', bytes: await readFile(path) },
  )
  const { frames, windows, unit, tags } = dicom
  assert.deepEqual(result, {
    ...{ frames, windows, unit, tags, notes },
    bytes: await pixelHash(bytes),
    data: [-724, -684, -644],
    all: [0, 1, 2].map((frame) => [frame, 'image/webp']),
    problem: 'A browser cannot open a path. Pass a File, Blob, Uint8Array or URL.',
  })
})
