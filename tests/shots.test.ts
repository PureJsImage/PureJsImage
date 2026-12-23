import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary, findCopies, locate } from '../src/index.ts'

const library = createImageLibrary([pngCodec])
type Draw = (x: number, y: number) => number

// Smooth noise that can be read at any place, so a picture can be drawn at any size and turn.
function noise(seed: number): Draw {
  const at = (x: number, y: number) => {
    let v = Math.imul(x + 7919 * seed, 374761393) + Math.imul(y, 668265263)
    v = Math.imul(v ^ (v >>> 13), 1274126177)
    return ((v ^ (v >>> 16)) >>> 0) / 4294967296
  }
  const layer = (x: number, y: number, size: number) => {
    const i = Math.floor(x / size),
      j = Math.floor(y / size)
    const u = x / size - i,
      v = y / size - j
    return (
      (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) +
      (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
    )
  }
  return (x, y) => 255 * (0.6 * layer(x, y, 13) + 0.4 * layer(x + 500, y, 5))
}

const surface = noise(1),
  table = noise(5)
// Things at different distances: each square of 48 pixels moves by its own amount with the camera.
const scene =
  (camera: number): Draw =>
  (x, y) => {
    const near = (7 * Math.floor(x / 48) + 5 * Math.floor(y / 48)) % 4
    return surface(x + camera * near, y)
  }

/** Puts a picture of 320 by 240 on a larger one, at 80 percent and turned by 8 degrees. */
function poster(photo: Draw, scale = 0.8): Draw {
  const c = Math.cos(0.14) / scale,
    s = Math.sin(0.14) / scale
  return (x, y) => {
    const u = c * (x - 90) + s * (y - 50),
      v = -s * (x - 90) + c * (y - 50)
    return u >= 0 && v >= 0 && u < 320 && v < 240 ? photo(u, v) : table(x, y)
  }
}
function png(draw: Draw, width = 320, height = 240) {
  const data = Uint8Array.from({ length: width * height }, (_, i) =>
    draw((i % width) + 0.5, Math.floor(i / width) + 0.5),
  )
  return library.fromRaw(data, { width, height, format: 'gray8' }).png().toBuffer({})
}

it('tells another photo in a poster from a copy', async () => {
  const photo = await png(scene(0))
  const other = await locate(photo, { in: await png(poster(scene(1)), 440, 330) })
  expect(other).toMatchObject({
    kind: 'variant',
    reason: expect.stringContaining('moved by different amounts'),
  })
})

it('keeps a copy with a sticker, other brightness and a bent page', async () => {
  const bent: Draw = (x, y) =>
    x > 200 && x < 250 && y > 60 && y < 120
      ? 30
      : 40 + 0.7 * scene(0)(x + 3 * Math.sin(y / 80), y + 2 * (x / 320) ** 2)
  expect(
    await locate(await png(scene(0)), { in: await png(poster(bent), 440, 330) }),
  ).toMatchObject({ kind: 'copy', reason: 'The details agree at one position.' })
})

it('says when a part is too small to tell', async () => {
  const fine: Draw = (x, y) => surface(7 * x, 7 * y)
  const part = await png((x, y) => fine(x + 50, y + 30), 68, 68)
  expect(await locate(part, { in: await png(fine, 180, 140) })).toMatchObject({
    kind: 'copy',
    reason: expect.stringContaining('too little detail to tell'),
  })
})

it('keeps another photo on a page out of the group', async () => {
  // The search sees this wide page at 512 pixels. The photo is 117 pixels wide there, too few to
  // measure half a pixel, so it reads both files again.
  const placed = poster(scene(0.5), 1)
  const page: Draw = (x, y) => (x < 460 && y < 330 ? placed(x, y) : (3 * Math.floor(x / 40)) % 200)
  const report = await findCopies([
    { name: 'one.png', input: await png(scene(0)) },
    { name: 'two.png', input: await png(scene(0.5)) },
    { name: 'page.png', input: await png(page, 1400, 330) },
  ])
  expect(report.links).toMatchObject([
    { from: 'one.png', to: 'page.png', kind: 'separate-shot', reason: expect.any(String) },
    { from: 'one.png', to: 'two.png', kind: 'separate-shot', reason: expect.any(String) },
    { from: 'two.png', to: 'page.png', kind: 'turned' },
  ])
  expect(report.groups.map((g) => g.names)).toEqual([['page.png', 'two.png']])
})
