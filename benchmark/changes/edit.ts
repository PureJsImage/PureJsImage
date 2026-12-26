// Changes of a picture, each with the box that it covers.
import sharp, { type Sharp } from 'sharp'
import type { Random } from './random.ts'
import type { Box } from './truth.ts'

export interface Raw {
  readonly data: Buffer
  readonly width: number
  readonly height: number
}
export interface Edited {
  readonly before: Raw
  readonly after: Raw
  readonly box: Box
  readonly made: string
}

export const png = (raw: Raw) =>
  sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 3 } })

export async function rawOf(input: Sharp): Promise<Raw> {
  const { data, info } = await input
    .flatten({ background: '#fff' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  if (info.channels === 3) return { data, width: info.width, height: info.height }
  const rgb = Buffer.alloc(info.width * info.height * 3)
  for (let i = 0; i < info.width * info.height; i++)
    rgb.fill(data[i * info.channels] ?? 0, 3 * i, 3 * i + 3)
  return { data: rgb, width: info.width, height: info.height }
}

const drawn = async (raw: Raw, svg: string, left = 0, top = 0) =>
  rawOf(
    sharp(
      await png(raw)
        .composite([{ input: Buffer.from(svg), left, top }])
        .png()
        .toBuffer(),
    ),
  )

/** The pixels that differ, as one box. */
export function boxOf(a: Raw, b: Raw, least = 8): Box | undefined {
  let [left, top, right, bottom] = [a.width, a.height, -1, -1]
  for (let y = 0, i = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++, i += 3) {
      const apart = Math.max(
        Math.abs((a.data[i] ?? 0) - (b.data[i] ?? 0)),
        Math.abs((a.data[i + 1] ?? 0) - (b.data[i + 1] ?? 0)),
        Math.abs((a.data[i + 2] ?? 0) - (b.data[i + 2] ?? 0)),
      )
      if (apart <= least) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  return right < 0 ? undefined : [left, top, right - left + 1, bottom - top + 1]
}

/** An edit counts from this mean difference of some 5 by 5 pixels. */
export const leastVisible = 24

/** The largest mean difference of 5 by 5 pixels in the box, in the channel that shows it most. */
export function visibleIn(a: Raw, b: Raw, [left, top, width, height]: Box): number {
  let most = 0
  const right = Math.min(a.width, Math.ceil(left + width)) - 5
  const bottom = Math.min(a.height, Math.ceil(top + height)) - 5
  for (let y = Math.max(0, Math.floor(top)); y <= bottom; y++)
    for (let x = Math.max(0, Math.floor(left)); x <= right; x++)
      for (let c = 0; c < 3; c++) {
        let sum = 0
        for (let v = 0; v < 5; v++)
          for (let u = 0; u < 5; u++) {
            const i = ((y + v) * a.width + x + u) * 3 + c
            sum += Math.abs((a.data[i] ?? 0) - (b.data[i] ?? 0))
          }
        most = Math.max(most, sum / 25)
      }
  return most
}

const fonts = ['Liberation Sans', 'DejaVu Sans', 'Liberation Serif', 'Liberation Mono'] as const
const colors = ['#143d8c', '#8c1d18', '#1f6b35', '#222', '#6b4a12'] as const
const letters = 'ABCDEFGHKLMNPRSTUVXYZ'
const digits = '0123456789'

const other = (random: Random, letter: string) => {
  const set = digits.includes(letter) ? digits : letters
  for (;;) {
    const next = random.pick([...set])
    if (next !== letter) return next
  }
}

/** One letter with another one in its place. */
function changed(random: Random, text: string) {
  const at = random.pick([...text].flatMap((sign, i) => (/[A-Z0-9]/.test(sign) ? [i] : [])))
  return `${text.slice(0, at)}${other(random, text[at] ?? '')}${text.slice(at + 1)}`
}

function finish(before: Raw, after: Raw, made: string): Edited | undefined {
  const box = boxOf(before, after)
  return box && { before, after, box, made }
}

/** A sign is in both pictures, and one of its letters differs. */
export async function letter(random: Random, photo: Raw) {
  const word = Array.from({ length: random.whole(3, 7) }, () => random.pick([...letters])).join('')
  const text = `${word} ${random.whole(10, 989)}`
  const size = Math.max(
    18,
    Math.round(Math.max(photo.width, photo.height) * random.between(0.022, 0.06)),
  )
  const wide = Math.round(text.length * size * 0.72 + size)
  const high = Math.round(size * 1.7)
  if (wide > photo.width || high > photo.height) return
  const left = random.whole(0, photo.width - wide)
  const top = random.whole(0, photo.height - high)
  const [font, color] = [random.pick(fonts), random.pick(colors)]
  const light = random.chance(0.5)
  const svg = (words: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${wide}" height="${high}"><rect width="100%" height="100%" rx="4" fill="${light ? '#f4f1e6' : color}"/><text x="${size / 2}" y="${size * 1.2}" font-family="${font}" font-weight="bold" font-size="${size}" fill="${light ? color : '#f4f1e6'}">${words}</text></svg>`
  return finish(
    await drawn(photo, svg(text), left, top),
    await drawn(photo, svg(changed(random, text)), left, top),
    `letter of ${size} pixels`,
  )
}

async function softMask(width: number, height: number) {
  const edge = Math.max(2, Math.round(Math.min(width, height) * 0.06))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><filter id="f"><feGaussianBlur stdDeviation="${edge / 2}"/></filter><rect x="${edge}" y="${edge}" width="${width - 2 * edge}" height="${height - 2 * edge}" rx="${edge}" fill="#fff" filter="url(#f)"/></svg>`
  return sharp(Buffer.from(svg)).ensureAlpha().extractChannel(3).raw().toBuffer()
}

/** A part is covered with another part of the photo, as when somebody removes an object. */
export async function gone(random: Random, photo: Raw) {
  const side = Math.min(photo.width, photo.height)
  const width = Math.round(side * random.between(0.06, 0.18))
  const height = Math.round(side * random.between(0.06, 0.18))
  const left = random.whole(0, photo.width - width)
  const top = random.whole(0, photo.height - height)
  const from = {
    left: random.whole(0, photo.width - width),
    top: random.whole(0, photo.height - height),
  }
  const mask = await softMask(width, height)
  const data = Buffer.from(photo.data)
  for (let y = 0, k = 0; y < height; y++)
    for (let x = 0; x < width; x++, k++) {
      const cover = (mask[k] ?? 0) / 255
      const to = ((top + y) * photo.width + left + x) * 3
      const source = ((from.top + y) * photo.width + from.left + x) * 3
      for (let c = 0; c < 3; c++)
        data[to + c] = Math.round(
          (photo.data[to + c] ?? 0) * (1 - cover) + (photo.data[source + c] ?? 0) * cover,
        )
    }
  return finish(photo, { ...photo, data }, `part of ${width} by ${height} replaced`)
}

/** A sticker or a small logo is new. */
export async function added(random: Random, photo: Raw) {
  const side = Math.round(Math.min(photo.width, photo.height) * random.between(0.06, 0.16))
  if (side < 24) return
  const [x, y] = [random.whole(0, photo.width - side), random.whole(0, photo.height - side)]
  const color = random.pick(colors)
  const shape = random.pick([
    `<circle cx="50" cy="50" r="46" fill="${color}"/><text x="50" y="62" font-size="32" font-family="Liberation Sans" font-weight="bold" text-anchor="middle" fill="#fff">NEW</text>`,
    `<path d="M50 4 62 38 98 38 69 59 80 94 50 73 20 94 31 59 2 38 38 38Z" fill="${color}"/>`,
    `<rect x="4" y="22" width="92" height="56" rx="8" fill="#fff" stroke="${color}" stroke-width="6"/><path d="M20 62 40 38 56 54 66 44 82 62Z" fill="${color}"/>`,
  ])
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 100 100">${shape}</svg>`
  return finish(photo, await drawn(photo, svg, x, y), `sticker of ${side} pixels`)
}

/** An object gets another color and keeps its brightness roughly. */
export async function recolored(random: Random, photo: Raw) {
  const side = Math.min(photo.width, photo.height)
  const [rx, ry] = [side * random.between(0.05, 0.14), side * random.between(0.05, 0.14)]
  const cx = random.between(rx, photo.width - rx)
  const cy = random.between(ry, photo.height - ry)
  const data = Buffer.from(photo.data)
  let colored = 0
  let count = 0
  for (let y = Math.floor(cy - ry); y < cy + ry; y++)
    for (let x = Math.floor(cx - rx); x < cx + rx; x++) {
      const far = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2
      if (far >= 1 || x < 0 || y < 0 || x >= photo.width || y >= photo.height) continue
      const i = (y * photo.width + x) * 3
      const [r, g, b] = [photo.data[i] ?? 0, photo.data[i + 1] ?? 0, photo.data[i + 2] ?? 0]
      count++
      if (Math.max(r, g, b) - Math.min(r, g, b) > 45) colored++
      const cover = Math.min(1, (1 - far) * 5)
      for (const [c, value] of [b, r, g].entries())
        data[i + c] = Math.round((photo.data[i + c] ?? 0) * (1 - cover) + value * cover)
    }
  if (colored < count * 0.5) return
  return finish(
    photo,
    { ...photo, data },
    `other color in ${Math.round(2 * rx)} by ${Math.round(2 * ry)}`,
  )
}

const head = (width: number, height: number, background = '#fff') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${background}"/>`

/** A chart or a floor plan of thin lines. In the second one, one line is moved or missing. */
export async function drawing(random: Random): Promise<Edited | undefined> {
  const [width, height] = [random.whole(700, 1300), random.whole(520, 900)]
  const plan = random.chance(0.5)
  const thick = random.whole(1, 3)
  const parts: string[] = []
  if (plan) {
    parts.push(
      `<rect x="40" y="40" width="${width - 80}" height="${height - 80}" fill="none" stroke="#111" stroke-width="${2 * thick}"/>`,
    )
    for (let i = random.whole(7, 12); i > 0; i--) {
      const across = random.chance(0.5)
      const [x, y] = [random.whole(60, width - 260), random.whole(60, height - 220)]
      const long = random.whole(90, 190)
      parts.push(
        `<line x1="${x}" y1="${y}" x2="${across ? x + long : x}" y2="${across ? y : y + long}" stroke="#111" stroke-width="${thick}"/>`,
      )
    }
    for (let i = 0; i < 6; i++)
      parts.push(
        `<text x="${random.whole(80, width - 160)}" y="${random.whole(90, height - 60)}" font-family="Liberation Sans" font-size="${random.whole(13, 20)}">Room ${random.whole(101, 499)}</text>`,
      )
  } else {
    for (let i = 0; i <= 5; i++) {
      const y = 50 + (i * (height - 110)) / 5
      parts.push(
        `<line x1="70" y1="${y}" x2="${width - 30}" y2="${y}" stroke="#ddd"/><text x="26" y="${y + 5}" font-family="DejaVu Sans" font-size="14">${100 - 20 * i}</text>`,
      )
    }
    for (let line = 0; line < random.whole(3, 5); line++) {
      let y = random.between(80, height - 100)
      const points = Array.from({ length: 12 }, (_, i) => {
        y = Math.max(60, Math.min(height - 70, y + random.between(-60, 60)))
        return `${Math.round(70 + (i * (width - 110)) / 11)},${Math.round(y)}`
      })
      parts.push(
        `<polyline points="${points.join(' ')}" fill="none" stroke="${random.pick(colors)}" stroke-width="${thick}"/>`,
      )
    }
  }
  const lines = parts.flatMap((part, i) =>
    /^<line x1="\d+" y1="\d+" x2="\d+" y2="\d+" stroke="#111"|^<polyline/.test(part) ? [i] : [],
  )
  const at = random.pick(lines)
  const moved = random.chance(0.5)
  const next = parts.map((part, i) =>
    i !== at
      ? part
      : moved
        ? `<g transform="translate(${random.whole(9, 24)} ${random.whole(9, 24)})">${part}</g>`
        : '',
  )
  const paper = random.chance(0.7) ? '#fff' : '#fbf8ee'
  const make = (list: readonly string[]) =>
    rawOf(sharp(Buffer.from(`${head(width, height, paper)}${list.join('')}</svg>`)))
  return finish(
    await make(parts),
    await make(next),
    `line of ${thick} pixels ${moved ? 'moved' : 'gone'}`,
  )
}

/** A page of a program with a table. In the second one, one digit differs. */
export async function screen(random: Random): Promise<Edited | undefined> {
  const dark = random.chance(0.35)
  const size = random.whole(13, 20)
  const rows = random.whole(7, 14)
  const columns = random.whole(4, 6)
  const [cell, line] = [Math.round(size * 8.5), Math.round(size * 2.3)]
  const width = cell * columns + 200
  const height = line * (rows + 2) + 120
  const ink = dark ? '#e6e6e6' : '#222'
  const font = random.pick(fonts)
  const values = Array.from({ length: rows }, () =>
    Array.from({ length: columns }, (_, i) =>
      i ? random.between(1, 9000).toFixed(random.whole(0, 2)) : `Item ${random.whole(100, 999)}`,
    ),
  )
  const draw = (table: readonly (readonly string[])[]) =>
    rawOf(
      sharp(
        Buffer.from(
          `${head(width, height, dark ? '#1e1f24' : '#fff')}<rect width="160" height="100%" fill="${dark ? '#2b2d35' : '#eef1f6'}"/><rect width="100%" height="44" fill="${dark ? '#33363f' : '#35557f'}"/><text x="20" y="29" font-family="${font}" font-size="18" fill="#fff">Stock and orders</text>${table
            .map(
              (row, r) =>
                row
                  .map(
                    (text, c) =>
                      `<text x="${180 + c * cell}" y="${90 + r * line}" font-family="${font}" font-size="${size}" fill="${ink}">${text}</text>`,
                  )
                  .join('') +
                `<line x1="170" y1="${90 + r * line + size * 0.7}" x2="${width - 20}" y2="${90 + r * line + size * 0.7}" stroke="${dark ? '#444' : '#ddd'}"/>`,
            )
            .join('')}</svg>`,
        ),
      ),
    )
  const [r, c] = [random.whole(0, rows - 1), random.whole(1, columns - 1)]
  const next = values.map((row, i) =>
    row.map((text, j) => (i === r && j === c ? changed(random, text) : text)),
  )
  return finish(await draw(values), await draw(next), `digit of ${size} pixels`)
}
