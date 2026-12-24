import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openPsd, type Picture, type PsdLayer, psdToImage } from '@purejsimage/psd'

const u16 = (...values: number[]) => values.flatMap((value) => [value >> 8, value & 255])
const u32 = (value: number) => u16(value >>> 16, value & 65_535)
const text = (value: string) => [...new TextEncoder().encode(value)]
const block = (data: number[]) => [...u32(data.length), ...data]

/** A gray PSD of 4 x 2 pixels with one layer of 1 x 1 pixel at x 3, y 1. */
function psd() {
  const channels = [...u16(1, 0), ...u32(3)]
  const extra = block([...u32(0), ...u32(0), 3, ...text('dot')])
  const bounds = [1, 3, 2, 4].flatMap(u32)
  const record = [...bounds, ...channels, ...text('8BIMnorm'), 255, 0, 0, 0, ...extra]
  const info = [...u16(1), ...record, ...u16(0), 90, 0]
  const layers = block([...block(info.length % 2 ? [...info, 0] : info), ...u32(0)])
  const header = [...text('8BPS'), ...u16(1, 0, 0, 0, 1), ...u32(2), ...u32(4), ...u16(8, 1)]
  const merged = [...u16(0), 10, 20, 30, 40, 50, 60, 70, 80]
  return Uint8Array.from([...header, ...u32(0), ...u32(0), ...layers, ...merged])
}

test('a PSD becomes a PNG, and so does one layer', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'purejsimage-psd-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const path = join(folder, 'art.psd')
  await writeFile(path, psd())

  const image: Picture = await psdToImage(path)
  assert.deepEqual([image.width, image.height, image.mimeType], [4, 2, 'image/png'])
  const file = await openPsd(path)
  t.after(() => file.close())
  const layers: readonly PsdLayer[] = file.layers
  assert.deepEqual(
    layers.map(({ name, x, y, width, height, hasPixels }) => [
      name,
      x,
      y,
      width,
      height,
      hasPixels,
    ]),
    [['dot', 3, 1, 1, 1, true]],
  )
  const layer = await file.toImage(0, { format: 'webp', lossless: true })
  assert.deepEqual([layer.width, layer.height, layer.mimeType], [1, 1, 'image/webp'])
  await assert.rejects(file.toImage(1), /This PSD has no layer 1/)
})
