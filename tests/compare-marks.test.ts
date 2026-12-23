import sharp, { type Sharp } from 'sharp'
import { expect, it } from 'vitest'
import { openImage } from '../src/index.ts'

const width = 440
const height = 240
const raw = { width, height, channels: 3 as const }

function numbers(seed: number) {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

/** Lines of small signs on paper. */
function page() {
  const next = numbers(3)
  const data = new Uint8Array(3 * width * height).fill(236)
  for (let y = 24; y < height - 24; y += 22)
    for (let x = 24; x < width - 24; x += 9)
      for (let dot = 0; dot < 35; dot++) {
        if (next() < 0.6) continue
        const [u, v] = [x + (dot % 5), y + Math.floor(dot / 5)]
        data.fill(40, 3 * (v * width + u), 3 * (v * width + u + 1))
      }
  return data
}
/** Smooth light with grain, as in a photo. */
function photo() {
  const next = numbers(9)
  return Uint8Array.from({ length: 3 * width * height }, (_, i) => {
    const [x, y] = [Math.floor(i / 3) % width, Math.floor(i / 3 / width)]
    return 128 + 60 * Math.sin(x / 37 + y / 90) + 30 * Math.cos(y / 21) + 14 * next()
  })
}

const claim =
  /A solid mark of (\d+) x \d+ pixels(?: of this picture)?(?:, at least (\d+) pixels from the edge,)? that is (\d+) of 255 levels darker or lighter/u

it.each([
  ['a page saved as JPEG', page(), (image: Sharp) => image.jpeg({ quality: 60 })],
  ['a photo saved as WebP', photo(), (image: Sharp) => image.webp({ quality: 70 })],
  [
    'a page with other light',
    page(),
    (image: Sharp) => image.linear(0.7, 40).blur(0.6).jpeg({ quality: 85 }),
  ],
])('finds marks of the size that the report names: %s', async (_name, original, save) => {
  const before = await sharp(original, { raw }).png({ compressionLevel: 1 }).toBuffer()
  const compare = async (data: Uint8Array) =>
    openImage(await save(sharp(data, { raw })).toBuffer())
      .compare({ with: before })
      .table()
  const [, size, edge = 0, levels] = (claim.exec((await compare(original)).report) ?? []).map(
    (value) => Number(value ?? 0),
  )
  if (!size || !levels) throw new Error('The report names no mark')
  expect(size).toBeLessThanOrEqual(24)
  // Marks at places that have nothing to do with the grid of the cells.
  const next = numbers(size + levels)
  let asked = 0
  let found = 0
  for (let round = 0; round < 2; round++) {
    const data = original.slice()
    const marks: { x: number; y: number }[] = []
    for (let i = 0; i < 8; i++) {
      const x = edge + Math.floor(next() * 40) + 100 * (i % 4)
      const y = edge + Math.floor(next() * 40) + 100 * Math.floor(i / 4)
      let sum = 0
      for (let v = y; v < y + size; v++)
        for (let u = x; u < x + size; u++) sum += Number(original[3 * (v * width + u)])
      const mean = sum / size / size
      const value = mean + (mean > 128 ? -levels : levels)
      for (let v = y; v < y + size; v++)
        data.fill(value, 3 * (v * width + x), 3 * (v * width + x + size))
      marks.push({ x, y })
    }
    const [, ...places] = (await compare(data)).rows()
    for (const { x, y } of marks) {
      asked++
      if (
        places.some(
          (place) =>
            Number(place.x) < x + size &&
            Number(place.x) + Number(place.width) > x &&
            Number(place.y) < y + size &&
            Number(place.y) + Number(place.height) > y,
        )
      )
        found++
    }
  }
  expect(found / asked).toBeGreaterThanOrEqual(0.95)
})

it('promises nothing for a full list, or without room to try', async () => {
  const original = page()
  const before = sharp(original, { raw })
  const data = original.slice()
  for (let i = 0; i < 32; i++)
    for (let v = 0; v < 12; v++) {
      const at = 3 * ((14 + 54 * Math.floor(i / 8) + v) * width + 14 + 52 * (i % 8))
      data.fill(128, at, at + 36)
    }
  const full = await openImage(await sharp(data, { raw }).jpeg({ quality: 70 }).toBuffer())
    .compare({ with: await before.clone().png().toBuffer() })
    .table()
  expect(full.rowCount).toBe(21)
  expect(full.report).toContain('The list is full, so smaller changes can be missing')
  expect(full.report).not.toContain('A solid mark')
  // One line of text in another light.
  const line = await before.extract({ left: 0, top: 20, width, height: 40 }).png().toBuffer()
  const { report } = await openImage(
    await sharp(line).linear(0.7, 40).blur(0.6).jpeg({ quality: 85 }).toBuffer(),
  )
    .compare({ with: line })
    .table()
  expect(report).toContain('How small a change can be and still be listed could not be measured')
})
