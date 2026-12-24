import sharp from 'sharp'
import { expect, it } from 'vitest'
import { convert, findCopies, locate, openImage, openView } from '../src/index.ts'
import { extract, inspect, preview, readPoint } from '../src/inspect/node.ts'
import type { PictureAddress } from '../src/picture.ts'
import { pdf } from './helpers/pdf.ts'

const jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#c08040' } })
  .jpeg()
  .toBuffer()
const gif = await sharp(
  Uint8Array.from({ length: 24 * 36 * 3 }, (_, i) => 80 * Math.floor(i / (24 * 12 * 3))),
  {
    raw: { width: 24, height: 36, channels: 3, pageHeight: 12 },
  },
)
  .gif()
  .toBuffer()
const figure = { file: pdf(), dataset: 0 }
const dng = 'tests/fixtures/dng/sensor.dng'

const calls: Record<string, (address: PictureAddress) => Promise<unknown>> = {
  inspect,
  preview,
  convert: (address) => convert(address, { format: 'png' }),
  locate: (address) => locate(address, { in: jpeg }),
  openView: async (address) => (await openView(address)).close(),
  openImage: (address) => openImage(address).statistics().table(),
}
const wrong: readonly [string, PictureAddress<Uint8Array>, string][] = [
  ['a channel of a photo', { file: jpeg, channel: 0 }, 'Set "component" to 0 for red'],
  ['an axis of a photo', { file: jpeg, at: { z: 1 } }, 'Set "frame" to choose an image'],
  ['a page of a photo', { file: jpeg, page: 2 }, 'set "frame" to a page or "dataset" to a layer'],
  ['a second frame of a photo', { file: jpeg, frame: 1 }, 'This file has one frame'],
  ['a missing frame', { file: gif, frame: 3 }, 'Set "frame" to a number from 0 to 2'],
  ['a missing color', { file: jpeg, component: 3 }, 'one of: 0 (red), 1 (green), 2 (blue)'],
]
it.each(wrong)('names the choice to use in every call: %s', async (_name, address, reason) => {
  for (const [name, call] of Object.entries(calls)) {
    const error = await call(address).then(
      () => new Error(`${name} took the choice`),
      (error: unknown) => error,
    )
    expect(error, name).toMatchObject({ code: 'INVALID_INPUT' })
    expect(error, name).toHaveProperty('message', expect.stringContaining(reason))
    expect(error, name).not.toHaveProperty('message', expect.stringContaining('file is complete'))
  }
  const { failed } = await findCopies([address])
  expect(failed).toEqual([{ file: 'input-1', message: expect.stringContaining(reason) }])
})

it('says which choices a figure has', async () => {
  await expect(preview({ ...figure, channel: 1 })).rejects.toThrow('Set "component" to a number')
  await expect(preview({ ...figure, frame: 1 })).rejects.toThrow('so leave it out')
})

it('keeps the color picture with kind color and refuses a kind that has no effect', async () => {
  const [plain, color] = [await preview(dng), await preview({ file: dng, kind: 'color' })]
  expect(Buffer.from(color.bytes).equals(Buffer.from(plain.bytes))).toBe(true)
  for (const file of [dng, 'tests/fixtures/exr/rgb.exr', jpeg]) {
    const picture = await convert(file, { format: 'png' })
    const same = await convert(file, { format: 'png', kind: 'color' })
    expect(Buffer.from(same.bytes).equals(Buffer.from(picture.bytes))).toBe(true)
  }
  await expect(
    convert({ file: dng, dataset: 0, kind: 'color' }, { format: 'png' }),
  ).rejects.toThrow('This image has no colors, so leave out "kind"')
  for (const kind of ['mask', 'labels'] as const) {
    const reason = `Set "kind" to "${kind}" in openImage or openView`
    await expect(preview(dng, { kind })).rejects.toThrow(reason)
    await expect(extract(dng, { kind })).rejects.toThrow(reason)
    await expect(readPoint(dng, { x: 0, y: 0, kind })).rejects.toThrow(reason)
    await expect(locate(dng, { in: dng, part: { kind } })).rejects.toThrow(reason)
  }
})

it('says in a view which picture of the file it shows', async () => {
  const [all, blue, second] = [
    await openView(jpeg, { name: 'a.jpg' }),
    await openView({ file: jpeg, component: 2 }, { name: 'a.jpg' }),
    await openView({ file: gif, frame: 1 }, { name: 'a.gif' }),
  ]
  await Promise.all([all, blue, second].map((view) => view.close()))
  expect(all.overview.shows).toMatch(/^All of a\.jpg, 40 x 30 pixels/u)
  expect(all.hidden).toMatch(/^Nothing\. Every pixel of the file is shown\./u)
  expect(blue.overview.shows).toMatch(/^All of a\.jpg, "component" 2 \(blue\), 40 x 30 pixels/u)
  expect(blue.hidden).toMatch(/^Nothing in this picture\./u)
  expect(blue.hidden).toContain('Only the blue values are shown, drawn as gray.')
  expect(second.overview.shows).toMatch(/^All of a\.gif, "frame" 1, 24 x 12 pixels/u)
})
