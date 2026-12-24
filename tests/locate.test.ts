import sharp from 'sharp'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary, ImageError, locate } from '../src/index.ts'
import { PictureIndex } from '../src/locate/index.ts'
import { sheet } from './helpers/cutout.ts'
import { editedPair } from './helpers/locate.ts'

function texture(seed: number, width = 192, height = 160) {
  let state = seed
  const data = Uint8Array.from({ length: width * height }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state >>> 24
  })
  return { width, height, data }
}
const library = createImageLibrary([pngCodec])
function png({ data, width, height }: ReturnType<typeof texture>) {
  return library.fromRaw(data, { width, height, format: 'gray8' }).png().toBuffer({})
}
it('reports both pixel maps and keeps the matrix in JSON', async () => {
  const whole = texture(1),
    part = texture(3, 106, 92)
  for (let i = 0; i < part.data.length; i++)
    part.data[i] = Number(whole.data[(Math.floor(i / 106) + 19) * 192 + 118 - (i % 106)])
  const result = await locate(await png(part), { in: await png(whole) })
  expect(result.answer).toBe('yes')
  if (result.answer !== 'yes') return
  expect(result.mirrored).toBe(true)
  expect(result.kind).toBe('copy')
  expect(result.toWhole(10, 12).x).toBeCloseTo(109, 0)
  expect(result.toPart(109, 31).y).toBeCloseTo(12, 0)
  expect(JSON.parse(JSON.stringify(result))).toMatchObject({ matrix: result.matrix, answer: 'yes' })
})
it('stops when the caller cancels', async () => {
  const picture = await png(texture(1))
  const reason = new Error('No longer needed')
  const signal = AbortSignal.abort(reason)
  await expect(locate(picture, { in: picture, signal })).rejects.toBe(reason)
  const selection = { signal: new AbortController().signal }
  await expect(
    locate(picture, { in: picture, signal, part: selection, whole: selection }),
  ).rejects.toBe(reason)
})

it('reports a variant when the positions agree across an edited picture', async () => {
  const { part, whole } = editedPair(160, 30)
  const found = await locate(part, { in: whole })
  expect(found).toMatchObject({ answer: 'yes', kind: 'variant', scale: 1 })
  if (found.answer !== 'yes') return
  expect(found.reason).toContain('different versions')
  expect(found.same).toBeLessThan(0.6)
  expect(found.toWhole(80, 80)).toEqual({ x: 80, y: 80 })
})
it('asks for more detail when a few corners and scattered squares agree', async () => {
  const { part, whole } = editedPair(224, 20)
  expect(await locate(part, { in: whole })).toMatchObject({
    answer: 'unclear',
    reason: expect.stringContaining('nearby blocks'),
  })
})
it('does not shrink a page of repeated icons onto one icon', async () => {
  const icon = texture(1, 32, 32)
  const page = texture(2, 224, 192)
  const whole = texture(3, 224, 192)
  for (let y = 0; y < page.height - 4; y++)
    for (let x = 0; x < page.width - 4; x++) {
      const value = Number(icon.data[(y % 32) * 32 + (x % 32)])
      page.data[y * page.width + x] = value
      if (x < 32 && y < 32) whole.data[(y + 63) * whole.width + x + 81] = value
    }
  expect((await locate(await png(page), { in: await png(whole) })).answer).toBe('no')
})
it('declines plain, repeated and unrelated pictures', async () => {
  const plain = texture(1)
  plain.data.fill(4)
  const tiles = texture(1)
  for (let i = 20; i < tiles.data.length; i++) tiles.data[i] = Number(tiles.data[i % 20])
  const image = await png(texture(2))
  for (const p of [plain, tiles])
    expect((await locate(await png(p), { in: image })).answer).toBe('unclear')
  expect((await locate(await png(texture(3)), { in: image })).answer).toBe('no')
})
it('reports uncertainty when the cutout appears twice', async () => {
  const p = texture(13, 128, 120),
    w = texture(5, 320, 160)
  for (let y = 0; y < p.height; y++)
    for (const x of [10, 170])
      w.data.set(p.data.subarray(y * 128, y * 128 + 128), 320 * (y + 10) + x)
  expect((await locate(await png(p), { in: await png(w) })).answer).toBe('unclear')
})
it('keeps candidates after loading and drops removed ids', () => {
  const index = new PictureIndex()
  const image = texture(37)
  index.add(1, texture(5))
  index.add(2, image)
  const saved = index.save()
  expect(saved.length).toBeLessThan(200000)
  const restored = PictureIndex.load(saved)
  expect(restored.candidates(image)[0]).toBe(2)
  expect(restored.bytes).toBeLessThan(200000)
  restored.remove(2)
  expect(restored.candidates(image)).not.toContain(2)
})
it('bounds damaged index reads', () => {
  const index = new PictureIndex()
  index.add(7, texture(3, 64, 64))
  const bytes = index.save()
  let seed = 77
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 500; i++) {
    const copy = bytes.slice(0, i % 2 ? bytes.length : next() % bytes.length)
    const k = next() % Math.max(1, copy.length)
    copy[k] = Number(copy[k]) ^ (1 << (next() % 8))
    try {
      PictureIndex.load(copy)
    } catch (e) {
      expect(e).toBeInstanceOf(ImageError)
    }
  }
})

it('distinguishes a repeated pattern from a grid with distinct cells', async () => {
  function board(step: number, distinct = false) {
    const width = distinct ? 192 : 960,
      height = 144
    const pixels = Uint8Array.from({ length: width * height }, (_, i) => {
      const x = Math.floor((i % width) / step),
        y = Math.floor(i / width / step)
      return distinct ? (x * 19 + y * 71 + x * y * 43) % 256 : ((x + y) % 2) * 255
    })
    return png({ data: pixels, width, height })
  }
  expect(await locate(await board(12), { in: await board(13) })).toMatchObject({
    answer: 'unclear',
    reason: expect.stringMatching(/repeat/),
  })
  const grid = await board(12, true)
  const jpg = await sharp(grid).resize(160).jpeg().toBuffer()
  expect(await locate(grid, { in: jpg })).toMatchObject({ answer: 'yes', kind: 'copy' })
})

it.each(['white', 'black', '#f1ecdd', '#555'])(
  'places a turned cutout on %s paper among similar shapes',
  async (paper) => {
    const { part, page } = await sheet(paper, 1, paper === '#555')
    const found = await locate(part, { in: page })
    expect(found).toMatchObject({ answer: 'yes', kind: 'copy' })
    if (found.answer !== 'yes') return
    expect(found.turn).toBeCloseTo(39, 0)
    expect(found.scale).toBeCloseTo(63 / 144, 2)
    const { x, y } = found.toWhole(72, 122)
    expect(x).toBeCloseTo(158, 0)
    expect(y).toBeCloseTo(240, 0)
  },
)
it.each([0, 2])('asks for a crop when a sheet has %i matching cutouts', async (copies) => {
  const { part, page } = await sheet('white', copies)
  expect(await locate(part, { in: page })).toMatchObject({
    answer: 'unclear',
    reason: expect.stringContaining('out of "in"'),
  })
})

it('gives a size limit when the shapes rule out a cutout', async () => {
  const { part, page } = await sheet('#444', 0)
  const narrow = await sharp(part).rotate(90).resize(195, 66, { fit: 'fill' }).png().toBuffer()
  expect(await locate(narrow, { in: page })).toMatchObject({
    answer: 'no',
    reason: expect.stringContaining('pixels'),
  })
})

it('asks which object to search for on a busy background', async () => {
  const part = await png(texture(1, 72, 64))
  const page = await png(texture(2, 340, 240))
  expect(await locate(part, { in: page })).toMatchObject({
    answer: 'unclear',
    reason: expect.stringContaining('in the original'),
  })
})

it('finds the turn of a round cutout by the pattern inside it', async () => {
  const width = 192,
    height = 192
  const data = new Uint8Array(width * height * 4)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) {
      const u = x - 96,
        v = y - 96
      if (u * u + v * v > 86 * 86) continue
      data[i] =
        data[i + 1] =
        data[i + 2] =
          135 +
          Math.sin(x / 4 + y / 8) * 32 +
          Math.sin(x / 8 - y / 4) * 32 +
          Math.sin((u * v) / 86) * 27
      data[i + 3] = 255
    }
  const part = await sharp(data, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer()
  const small = await sharp(part).resize(100).png().toBuffer()
  const input = await sharp(small).rotate(73, { background: '#0000' }).png().toBuffer()
  const page = await sharp({
    create: { width: 1120, height: 430, channels: 3, background: '#eee4d9' },
  })
    .composite([{ input }])
    .jpeg({ quality: 83 })
    .toBuffer()
  const found = await locate(part, { in: page })
  expect(found.answer).toBe('yes')
  if (found.answer === 'yes') {
    expect(found.turn).toBeCloseTo(73, 0)
    expect(found.scale).toBeCloseTo(100 / 192, 2)
  }
})
