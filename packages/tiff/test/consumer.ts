import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  openTiff,
  type Picture,
  type TiffImage,
  type TiffValues,
  tiffToImages,
} from '@purejsimage/tiff'

/** A TIFF with a page of 16-bit values for each number. The values start there and grow by one. */
function tiffOf(starts: readonly number[]) {
  const width = 4
  const height = 3
  const page = 2 * width * height + 2 + 12 * 9 + 4
  const bytes = new Uint8Array(8 + starts.length * page)
  const view = new DataView(bytes.buffer)
  bytes.set([0x49, 0x49, 42, 0])
  for (const [i, start] of starts.entries()) {
    const data = 8 + i * page
    const directory = data + 2 * width * height
    view.setUint32(i ? data - 4 : 4, directory, true)
    for (let k = 0; k < width * height; k++) view.setUint16(data + 2 * k, start + k, true)
    view.setUint16(directory, 9, true)
    const tags = [
      [256, width],
      [257, height],
      [258, 16],
      [259, 1],
      [262, 1],
      [273, data],
      [277, 1],
      [278, height],
      [279, 2 * width * height],
    ] as const
    for (const [k, [tag, value]] of tags.entries()) {
      const at = directory + 2 + 12 * k
      view.setUint16(at, tag, true)
      view.setUint16(at + 2, 4, true)
      view.setUint32(at + 4, 1, true)
      view.setUint32(at + 8, value, true)
    }
  }
  return bytes
}

test('pages become pictures, and values stay as stored', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'purejsimage-tiff-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const path = join(folder, 'scan.tif')
  await writeFile(path, tiffOf([1000, 40000]))

  const pictures: Picture[] = []
  for await (const picture of tiffToImages(path, { range: [1000, 1011] })) pictures.push(picture)
  assert.deepEqual(
    pictures.map(({ width, height, mimeType }) => [width, height, mimeType]),
    [
      [4, 3, 'image/png'],
      [4, 3, 'image/png'],
    ],
  )
  const tiff = await openTiff(path)
  t.after(() => tiff.close())
  const images: readonly TiffImage[] = tiff.images
  assert.deepEqual(
    images.map(({ type, width }) => [type, width]),
    [
      ['uint16', 4],
      ['uint16', 4],
    ],
  )
  const values: TiffValues = await tiff.values(1)
  // A type that the package cannot find would be `any`. Then this line does not compile.
  const typed: 0 extends 1 & TiffValues ? never : true = true
  assert(typed)
  const { data, sampleType } = values
  assert.equal(sampleType, 'uint16')
  assert.deepEqual([...data].slice(0, 3), [40000, 40001, 40002])
  await assert.rejects(tiff.toImage(2), /This TIFF has no image 2/)
})
