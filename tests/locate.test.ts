import sharp from 'sharp'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary, ImageError, locate } from '../src/index.ts'
import { PictureIndex } from '../src/locate/index.ts'
import { sheet } from './helpers/cutout.ts'
import { facade, window } from './helpers/facade.ts'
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
it.each([
  [0, 'out of "in"'],
  [2, 'Several places fit'],
] as const)('gives the reason when a sheet has %i matching cutouts', async (copies, reason) => {
  const { part, page } = await sheet('white', copies)
  expect(await locate(part, { in: page })).toMatchObject({
    answer: 'unclear',
    reason: expect.stringContaining(reason),
  })
})

const several = { answer: 'unclear', reason: expect.stringContaining('Several places fit') }
it('does not choose one of many equal windows', async () => {
  const whole = await facade()
  const crop = sharp(whole).extract(window)
  const { sheet, ...found } = await locate(await crop.jpeg().toBuffer(), { in: whole, sheet: true })
  expect(found).toEqual(several)
  expect(sheet?.mimeType).toBe('image/png')
  expect(await locate(await crop.png().toBuffer(), { in: whole })).toEqual(several)
  expect(await locate(await crop.flop().png().toBuffer(), { in: whole })).toEqual(several)
  const two = sharp(whole).extract({ ...window, width: 340 })
  expect(await locate(await two.jpeg().toBuffer(), { in: whole })).toEqual(several)
})
it.each([
  [300, 540, 300, 100],
  [300, 440, 300, 100],
  [490, 540, 300, 100],
  [300, 30, 200, 60],
  [350, 60, 300, 300],
  [640, 60, 60, 60],
])('does not choose one place for a cut through equal windows: %i %i %i %i', async (...cut) => {
  const [left, top, width, height] = cut
  const whole = await facade()
  const part = sharp(whole).extract({ left, top, width, height })
  expect(await locate(await part.png().toBuffer(), { in: whole })).toEqual(several)
})
// A form with empty rows: straight lines, a switch at the end of each row and a name at the start.
const form = () => {
  let body =
    '<rect width="1200" height="780" fill="#f3f4f8"/><rect width="260" height="780" fill="#1f2845"/>'
  for (let i = 0; i < 3; i++) {
    const y = 80 + i * 220
    body += `<rect x="300" y="${y}" width="860" height="180" fill="#fff" stroke="#d8dbe4"/>
      <path d="M300 ${y + 90}h860" stroke="#e4e6ee"/><circle cx="${1080 - i * 9}" cy="${y + 45}" r="${10 + i * 5}" fill="#1a9b6c"/>
      <path d="M330 ${y + 36}h${60 + i * 23}m-20 9h-30m-9 7h${31 - i * 4}" stroke="#222" stroke-width="5"/>`
  }
  return sharp(Buffer.from(`<svg width="1200" height="780">${body}</svg>`))
    .png()
    .toBuffer()
}
it.each([
  [550, 230, 100, 100],
  [620, 100, 300, 300],
  [700, 420, 200, 200],
  [160, 280, 200, 60],
])('does not choose one place along straight lines: %i %i %i %i', async (...cut) => {
  const [left, top, width, height] = cut
  const whole = await form()
  const part = sharp(whole).extract({ left, top, width, height })
  expect(await locate(await part.png().toBuffer(), { in: whole })).toEqual(several)
  expect(await locate(await part.jpeg().toBuffer(), { in: whole })).toEqual(several)
})
it('finds a cut that a switch or a name tells apart, and no photo that the form does not show', async () => {
  const whole = await form()
  for (const [left, top] of [
    [900, 80],
    [310, 300],
  ] as const) {
    const part = sharp(whole).extract({ left, top, width: 230, height: 100 })
    const found = await locate(await part.png().toBuffer(), { in: whole })
    expect(found).toMatchObject({ answer: 'yes', kind: 'copy', scale: 1 })
    if (found.answer === 'yes') expect(found.toWhole(0, 0)).toEqual({ x: left, y: top })
  }
  expect((await locate(await png(texture(5, 220, 180)), { in: whole })).answer).toBe('no')
})
it.each([
  [120, 90, 60, 60],
  [530, 410, 100, 60],
  [310, 642, 200, 60],
  [752, 130, 100, 300],
  [421, 335, 300, 300],
])('finds a cut from a page of small marks again: %i %i %i %i', async (...cut) => {
  const [left, top, width, height] = cut
  let words = '<rect width="1000" height="760" fill="#fff"/>',
    random = 7
  const next = (n: number) => {
    random = (random * 48271) % 2147483647
    return random % n
  }
  for (let y = 60; y < 720; y += 18)
    for (let x = 60; x < 900; x += 12) {
      const tall = 5 + next(8)
      if (next(7))
        words += `<rect x="${x}" y="${y - tall}" width="${2 + next(8)}" height="${tall}"/>`
    }
  const page = await sharp(Buffer.from(`<svg width="1000" height="760">${words}</svg>`))
    .png()
    .toBuffer()
  const part = await sharp(page).extract({ left, top, width, height }).png().toBuffer()
  const found = await locate(part, { in: page })
  expect(found).toMatchObject({ answer: 'yes', turn: 0, scale: 1, mirrored: false })
  if (found.answer === 'yes') expect(found.toWhole(0, 0)).toEqual({ x: left, y: top })
  // Marks that go on past the edge are no complete object, so nothing rules them out.
  const small = await sharp(part)
    .resize(Math.round(width * 0.7))
    .png()
    .toBuffer()
  expect((await locate(small, { in: page })).answer).not.toBe('no')
})
it.each([
  '<path d="M66 118 v-22 l5 -9 l6 7 h6 l6 -7 l5 9 v22z" fill="#111"/>',
  '<path d="M12 14 l14 18 l-6 10 l18 16" stroke="#dfe7ee" stroke-width="3" fill="none"/>',
])('finds the one window that differs, and no single place for the others', async (change) => {
  const whole = await facade(change)
  const changed = await sharp(whole).extract(window).jpeg().toBuffer()
  const found = await locate(changed, { in: whole })
  expect(found).toMatchObject({ answer: 'yes', kind: 'copy', mirrored: false, scale: 1 })
  if (found.answer === 'yes') expect(found.toWhole(0, 0)).toEqual({ x: window.left, y: window.top })
  const other = sharp(whole).extract({ ...window, left: window.left + 190 })
  expect(await locate(await other.jpeg().toBuffer(), { in: whole })).toEqual(several)
})
it('tells two equal windows from two windows with one difference', async () => {
  const change = '<rect x="60" y="10" width="40" height="50" fill="#f2d98b"/>'
  const [whole, equal] = await Promise.all(
    [change, ''].map(async (c) =>
      sharp(await facade(c))
        .extract({ left: 400, top: 200, width: 390, height: 210 })
        .png()
        .toBuffer(),
    ),
  )
  const plain = { left: 210, top: 20, width: 150, height: 170 }
  const part = await sharp(whole).extract(plain).jpeg().toBuffer()
  const found = await locate(part, { in: whole ?? '' })
  expect(found).toMatchObject({ answer: 'yes', kind: 'copy', mirrored: false })
  if (found.answer === 'yes') expect(found.toWhole(0, 0).x).toBeCloseTo(plain.left, 0)
  expect(await locate(part, { in: equal ?? '' })).toEqual(several)
})
it('says that several places fit in a wall of equal bricks', async () => {
  let bricks = '<rect width="960" height="600" fill="#c9c2b8"/>'
  for (let i = 0; i < 100; i++) {
    const row = Math.floor(i / 10)
    bricks += `<rect x="${(i % 10) * 120 - (row % 2) * 60 + 4}" y="${row * 60 + 4}" width="112" height="52" fill="#a5523c"/>`
  }
  const wall = await sharp(Buffer.from(`<svg width="960" height="600">${bricks}</svg>`))
    .jpeg()
    .toBuffer()
  const part = await sharp(wall)
    .extract({ left: 300, top: 200, width: 260, height: 200 })
    .png()
    .toBuffer()
  expect(await locate(part, { in: wall })).toEqual(several)
})
it('does not call a symmetric picture mirrored', async () => {
  const star = `<path d="M60 10 L75 45 L110 45 L82 68 L93 105 L60 83 L27 105 L38 68 L10 45 L45 45Z" fill="#d1495b"/>
    <circle cx="60" cy="58" r="12" fill="#edae49"/><rect x="20" y="112" width="80" height="6" fill="#00798c"/>`
  const lines = Array.from(
    { length: 24 },
    (_, i) =>
      `<rect x="${30 + ((i * 71) % 90)}" y="${30 + i * 20}" width="${120 + ((i * 53) % 200)}" height="8"/>`,
  )
  const page = await sharp(
    Buffer.from(
      `<svg width="700" height="540"><rect width="700" height="540" fill="#fff"/>${lines.join('')}<g transform="translate(500,300)">${star}</g></svg>`,
    ),
  )
    .removeAlpha()
    .png()
    .toBuffer()
  const part = sharp(page).extract({ left: 490, top: 300, width: 140, height: 130 }).flop()
  expect(await locate(await part.png().toBuffer(), { in: page })).toMatchObject({
    answer: 'yes',
    mirrored: false,
    turn: 0,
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

it('finds a part of a JPEG chart with thin colored lines exactly', async () => {
  const [width, height] = [1600, 992]
  const chart = await sharp('docs-astro/public/assets/competitors-speed-2026-08-10.png')
    .flatten({ background: '#fff' })
    .toColourspace('srgb')
    .resize(width, height, { fit: 'fill' })
    .raw()
    .toBuffer()
  const jpeg = { quality: 75, chromaSubsampling: '4:2:0' }
  const large = await sharp(chart, { raw: { width, height, channels: 3 } })
    .jpeg(jpeg)
    .toBuffer()
  const crop = await sharp(chart, { raw: { width, height, channels: 3 } })
    .extract({ left: 567, top: 2, width: 346, height: 305 })
    .png()
    .toBuffer()
  const part = await sharp(crop).resize(173).jpeg(jpeg).toBuffer()
  const found = await locate(part, { in: large })
  const corner = found.answer === 'yes' ? found.corners[0] : undefined
  // Reduced colors that are quicker to decode gave a place 19 pixels away.
  expect(corner && Math.hypot(corner.x - 567, corner.y - 2)).toBeLessThan(1)
})
