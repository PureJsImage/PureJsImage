import sharp from 'sharp'

/** Size of the pictures with small known changes. */
const W = 384
const H = 288
const raw = { width: W, height: H, channels: 3 as const }

export interface Edit {
  readonly name: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export const saved = [
  ['png', 1, 0],
  ['jpeg', 1, 50],
  ['jpeg', 1, 75],
  ['jpeg', 1, 95],
  ['jpeg', 0.37, 50],
  ['jpeg', 0.5, 85],
  ['jpeg', 1.6, 90],
  ['webp', 1, 80],
  ['webp', 0.65, 70],
  ['bright', 1, 80],
] as const

export const small = (file: string) =>
  sharp(file).resize(W, H).flatten().removeAlpha().raw().toBuffer()

/** Brightness of a box: its mean and deviation. */
function light(data: Uint8Array, x: number, y: number, width: number, height: number) {
  let sum = 0
  let squares = 0
  for (let v = y; v < y + height; v++)
    for (let u = x; u < x + width; u++) {
      const at = 3 * (v * W + u)
      const value = (Number(data[at]) + 2 * Number(data[at + 1]) + Number(data[at + 2])) / 4
      sum += value
      squares += value * value
    }
  const mean = sum / (width * height)
  return { mean, spread: Math.sqrt(Math.max(0, squares / (width * height) - mean * mean)) }
}

/**
 * Five small changes: a square, a pale word, a digit, a red tint and a cross. Half of them lie on
 * texture. `source` and `variant` move them, so that each pair has other places.
 */
export function smallEdits(original: Uint8Array, source: number, variant: number) {
  const before = Uint8Array.from(original)
  const after = Uint8Array.from(original)
  const edits: Edit[] = []
  for (const [which, [name, width, height]] of (
    [
      ['square', 8, 8],
      ['pale word', 30, 10],
      ['digit', 9, 15],
      ['red tint', 16, 16],
    ] as const
  ).entries()) {
    const section = (which + source + variant) % 4
    const busy = (source + variant + which) % 2 === 1
    const left = 20 + 210 * (section % 2)
    const top = 21 + 144 * (section >> 1)
    let best = busy ? -1 : Number.POSITIVE_INFINITY
    let [x, y, mean] = [0, 0, 0]
    for (let u = left + variant; u < left + 100; u += 13)
      for (let v = top + (source % 5); v < top + 94; v += 11) {
        const found = light(before, u, v, width, height)
        if (busy ? found.spread > best : found.spread < best) {
          best = found.spread
          x = u
          y = v
          mean = found.mean
        }
      }
    const ink = mean > 128 ? 0 : 255
    const word = ['110101101101110', '111100110100111', '101111111101101', '111101101101111']
    for (let r = 0; r < height; r++)
      for (let c = 0; c < width; c++) {
        const at = 3 * ((r + y) * W + x + c)
        const dot = Math.floor(r / 3) * 3 + Math.floor(c / 3)
        if (name === 'red tint')
          after[at] = Math.max(0, Math.min(255, Number(before[at]) + (mean > 128 ? -20 : 20)))
        else if (name === 'square') after.fill(ink, at, at + 3)
        else if (name === 'pale word') {
          if (c % 8 < 6 && word[c >> 3]?.[(r >> 1) * 3 + ((c % 8) >> 1)] === '1')
            for (let p = at; p < at + 3; p++)
              after[p] = Math.round(Number(before[p]) * 0.5 + ink * 0.5)
        } else {
          if ('111101111101111'[dot] === '1') before.fill(ink, at, at + 3)
          if ('111001111100111'[dot] === '1') after.fill(ink, at, at + 3)
        }
      }
    edits.push({ name, x, y, width, height })
  }
  const cross = { name: 'cross', x: 186, y: 138, width: 12, height: 12 }
  const ink = light(before, cross.x, cross.y, 12, 12).mean > 128 ? 0 : 255
  for (let r = 0; r < 12; r++)
    for (let c = 0; c < 12; c++) {
      const at = 3 * ((r + cross.y) * W + cross.x + c)
      if (Math.min(Math.abs(c - r), Math.abs(c + r - 11)) <= 1) after.fill(ink, at, at + 3)
    }
  edits.push(cross)
  return { before, after, edits }
}

export const png = (data: Uint8Array) => sharp(data, { raw }).png().toBuffer()
export const jpeg = (data: Uint8Array, quality: number) =>
  sharp(data, { raw }).jpeg({ quality }).toBuffer()
/** Saved again in one of the ten ways of `saved`. */
export function savedAgain(data: Uint8Array, [format, scale, quality]: (typeof saved)[number]) {
  const image = sharp(data, { raw }).resize(Math.round(scale * W))
  if (format === 'png') return image.png().toBuffer()
  if (format === 'webp') return image.webp({ quality }).toBuffer()
  return (format === 'bright' ? image.linear(1, 7) : image).jpeg({ quality }).toBuffer()
}
