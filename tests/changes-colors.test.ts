import sharp, { type Sharp } from 'sharp'
import { describe, expect, it } from 'vitest'
import { findChanges } from '../src/changes/node.ts'

it('finds color edits of equal brightness in full and partial blocks in either order', async () => {
  const raw = { width: 65, height: 65, channels: 3 as const }
  const pixels = Buffer.alloc(65 * 65 * 3)
  for (let y = 0; y < 65; y++) pixels.fill(y % 2 ? 200 : 76, y * 195, (y + 1) * 195)
  const before = await sharp(pixels, { raw }).png().toBuffer()
  // Red has the same rounded brightness as gray 76.
  pixels.set([255, 0, 0], 7 * 3)
  pixels.set([255, 0, 0], pixels.length - 3)
  const after = await sharp(pixels, { raw }).png().toBuffer()
  for (const [a, b] of [
    [before, after],
    [after, before],
  ] as const) {
    const report = await findChanges(a, b)
    expect(report).toMatchObject({
      failed: [],
      pictures: [{ verdict: 'edited', changes: [{ old: [64, 64, 1, 1] }, { old: [0, 0, 8, 8] }] }],
    })
  }
})

describe('pictures without detail', () => {
  const svg = (body: string) =>
    sharp(
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">${body}</svg>`),
    )
  const verdict = async (old: Sharp, next: Sharp) => {
    const { counts } = await findChanges(await old.toBuffer(), await next.toBuffer())
    return Object.keys(counts)
  }

  it('sees another color of a picture with one color', async () => {
    const full = (color: string) => svg(`<rect width="64" height="64" fill="${color}"/>`)
    const red = full('rgb(212,40,20)')
    expect(await verdict(red.png(), full('rgb(20,135,20)').png())).toEqual(['edited'])
    expect(await verdict(red.png(), red.clone().jpeg())).toEqual(['same'])
  })

  it('does not call pictures the same when other parts are transparent', async () => {
    const mark = '<circle cx="30" cy="30" r="20" fill="#036"/>'
    const clear = svg(mark)
    const white = svg(`<rect width="64" height="64" fill="#fff"/>${mark}`)
    expect(await verdict(clear.png(), white.png())).toEqual(['unclear'])
    expect(await verdict(clear.png(), clear.clone().webp())).toEqual(['same'])
  })
})
