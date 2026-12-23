import { blurred, brightness, type Color, type Picture } from './draw.ts'
import { normals, type Random } from './random.ts'

/** What a second scan or an edited copy does to the whole picture. */
export interface Look {
  readonly turn: number
  readonly scale: number
  readonly dx: number
  readonly dy: number
  /** Bends of the paper, in pixels. */
  readonly warp: number
  readonly phase: number
  readonly blur: number
  readonly gamma: number
  readonly black: number
  readonly white: Color
  /** Uneven light, as a share of the brightness. */
  readonly light: number
  readonly angle: number
  readonly noise: number
  readonly gray: boolean
}
const still = { turn: 0, scale: 1, dx: 0, dy: 0, warp: 0 }

/** The first scan of a page: nearly white paper and a little noise. */
export const firstScan = (look: Look): Look => ({
  ...look,
  ...still,
  blur: 0.35,
  gamma: 1,
  black: 0.03,
  white: [0.98, 0.98, 0.96],
  light: 0.02,
  noise: 1.2,
  gray: false,
})

/** Another scan, or a photo that somebody made brighter, warmer or smaller. */
export function randomLook(random: Random, scan: boolean): Look {
  const { between } = random
  const dull = between(0.72, 1)
  const look: Look = {
    ...still,
    phase: between(0, 6),
    blur: 0,
    gamma: between(0.8, 1.25),
    black: between(0, 0.17),
    white: [dull * between(0.94, 1), dull * between(0.93, 1), dull * between(0.82, 1)],
    light: 0,
    angle: between(0, 6),
    noise: 0,
    gray: false,
  }
  if (!scan) return random.next() < 0.4 ? { ...look, scale: between(0.6, 1.3) } : look
  return {
    ...look,
    turn: between(-2, 2),
    scale: random.pick([1, between(0.72, 1), between(1, 1.4)]),
    dx: between(-14, 14),
    dy: between(-14, 14),
    warp: random.pick([0, between(0, 1), between(1, 2)]),
    blur: between(0.2, 1),
    light: between(0, 0.14),
    noise: between(0, 4),
    gray: random.next() < 0.15,
  }
}

/** Turned, scaled, moved and bent. Outside the page there is paper, outside a photo its edge. */
function moved(page: Picture, look: Look, paper: boolean): Picture {
  const { width: W, height: H } = page
  const width = Math.round(W * look.scale)
  const height = Math.round(H * look.scale)
  const from = (look.scale < 1 ? blurred(page, 0.45 / look.scale - 0.25) : page).data
  const c = Math.cos((look.turn * Math.PI) / 180)
  const s = Math.sin((look.turn * Math.PI) / 180)
  const back = [0, 1, 2].map((channel) => {
    const values: number[] = []
    for (let i = channel; i < page.data.length; i += 291) values.push(Number(page.data[i]))
    return Number(values.sort((a, b) => a - b)[values.length >> 1])
  })
  const data = new Float32Array(3 * width * height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 3) {
      const u = (x + 0.5) / look.scale - W / 2
      const v = (y + 0.5) / look.scale - H / 2
      let X = c * u + s * v + W / 2 - 0.5 + look.dx
      let Y = -s * u + c * v + H / 2 - 0.5 + look.dy
      if (look.warp) {
        const { warp, phase } = look
        X += warp * Math.sin((Y / H) * 5 + phase) * Math.cos((X / W) * 3 + 2 * phase)
        Y += warp * Math.sin((X / W) * 6 + 3 * phase)
      }
      if (paper && (X < 0 || Y < 0 || X > W - 1 || Y > H - 1)) {
        data.set(back, i)
        continue
      }
      X = Math.max(0, Math.min(W - 1, X))
      Y = Math.max(0, Math.min(H - 1, Y))
      const left = Math.min(W - 2, Math.floor(X))
      const top = Math.min(H - 2, Math.floor(Y))
      const a = X - left
      const b = Y - top
      const at = 3 * (top * W + left)
      for (let k = 0; k < 3; k++)
        data[i + k] =
          (1 - b) * ((1 - a) * Number(from[at + k]) + a * Number(from[at + 3 + k])) +
          b * ((1 - a) * Number(from[at + 3 * W + k]) + a * Number(from[at + 3 * W + 3 + k]))
    }
  return { width, height, data }
}

/** The picture as it looks after this scanner or this edit. */
export function seen(page: Picture, look: Look, random: Random, paper: boolean): Picture {
  const same = look.scale === 1 && !look.turn && !look.dx && !look.dy && !look.warp
  let picture = same ? page : moved(page, look, paper)
  if (look.blur) picture = blurred(picture, look.blur)
  const { width, height } = picture
  const data = new Float32Array(picture.data.length)
  const tones = look.white.map((white) =>
    Float32Array.from(
      { length: 4097 },
      (_, i) => 255 * (look.black + (i / 4096) ** look.gamma * (white - look.black)),
    ),
  )
  const cosine = Math.cos(look.angle)
  const sine = Math.sin(look.angle)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 3) {
      const u = x / width - 0.5
      const v = y / height - 0.5
      const light = look.light
        ? 1 -
          look.light * (0.5 + cosine * u + sine * v) -
          0.5 * look.light * Math.cos(4 * u + 5 * v + look.angle)
        : 1
      const gray = look.noise ? 0.8 * look.noise * normal(random) : 0
      for (let c = 0; c < 3; c++) {
        const level = Math.max(0, Math.min(4096, Math.round((picture.data[i + c] ?? 0) * 16.0627)))
        const grain = look.noise ? 0.6 * look.noise * normal(random) : 0
        data[i + c] = Number(tones[c]?.[level]) * light + gray + grain
      }
    }
  const out = { width, height, data }
  if (look.gray) {
    const gray = brightness(out)
    for (let i = 0; i < data.length; i++) data[i] = Number(gray[Math.floor(i / 3)])
  }
  return out
}
const normal = (random: Random) => Number(normals[Math.floor(65536 * random.next())])
