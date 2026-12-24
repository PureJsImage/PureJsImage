import {
  type Box,
  brightness,
  type Color,
  copyOf,
  type Line,
  lettering,
  type Mask,
  moved,
  type Picture,
  stamp,
  strokes,
  turned,
  word,
} from './draw.ts'
import type { Random } from './random.ts'

export interface Change extends Box {
  readonly kind: string
}
export const pageEdits = ['letter', 'word out', 'word in', 'stamp', 'line', 'tint', 'recolor']
export const photoEdits = ['word in', 'line', 'tint', 'patch', 'stamp']
export const screenEdits = ['letter', 'word out', 'word in', 'patch', 'tint', 'recolor']

const words =
  'AMOUNT VALLEY TABLE NORTH TOTAL SAMPLE REGION BETWEEN RIVER PRESSURE FIGURE MODEL SEVEN'.split(
    ' ',
  )

/** Pixels that are much darker than the paper around them. */
function inkOf(gray: Float32Array, width: number, height: number): Uint8Array {
  const w = Math.ceil(width / 8)
  const h = Math.ceil(height / 8)
  const paper = new Float32Array(w * h)
  const near: number[] = []
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      near.length = 0
      for (let v = Math.max(0, y - 4); v <= Math.min(h - 1, y + 4); v++)
        for (let u = Math.max(0, x - 4); u <= Math.min(w - 1, x + 4); u++)
          near.push(Number(gray[8 * v * width + 8 * u]))
      near.sort((a, b) => a - b)
      paper[y * w + x] = Number(near[Math.floor(0.8 * (near.length - 1))])
    }
  const ink = new Uint8Array(width * height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++)
      if (Number(gray[i]) < Number(paper[(y >> 3) * w + (x >> 3)]) - 60) ink[i] = 1
  return ink
}

/** Ink grown sideways, so that the letters of a word touch. */
function grown(ink: Uint8Array, width: number, height: number): Uint8Array {
  const reach = Math.max(2, Math.round(width / 400))
  const out = new Uint8Array(ink.length)
  for (let y = 1; y < height - 1; y++)
    for (let x = reach; x < width - reach; x++)
      if (ink[y * width + x])
        for (let v = y - 1; v <= y + 1; v++)
          out.fill(1, v * width + x - reach, v * width + x + reach + 1)
  return out
}

/** The box around each connected piece. */
function pieces(mask: Uint8Array, width: number, height: number): Box[] {
  const seen = mask.slice()
  const boxes: Box[] = []
  const stack: number[] = []
  for (let start = 0; start < seen.length; start++) {
    if (!seen[start]) continue
    let left = width
    let right = 0
    let top = height
    let bottom = 0
    seen[start] = 0
    stack.push(start)
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      const x = at % width
      const y = Math.floor(at / width)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      for (const [near, inside] of [
        [at - 1, x > 0],
        [at + 1, x < width - 1],
        [at - width, y > 0],
        [at + width, y < height - 1],
      ] as const)
        if (inside && seen[near]) {
          seen[near] = 0
          stack.push(near)
        }
    }
    boxes.push({ x: left, y: top, width: right - left + 1, height: bottom - top + 1 })
  }
  return boxes
}

const median = (values: number[]) =>
  Number(values.sort((a, b) => a - b)[Math.floor(values.length / 2)])

/** One change at a random place that has room for it, or `undefined` when there is none. */
function edit(page: Picture, kind: string, random: Random, taken: readonly Box[], paper: boolean) {
  const { width: W, height: H, data } = page
  const gray = brightness(page)
  const gap = 26
  const free = ({ x, y, width, height }: Box) =>
    x >= 12 &&
    y >= 12 &&
    x + width <= W - 12 &&
    y + height <= H - 12 &&
    taken.every(
      (t) =>
        x + width + gap < t.x ||
        t.x + t.width + gap < x ||
        y + height + gap < t.y ||
        t.y + t.height + gap < y,
    )
  /** Mean and deviation of the brightness in a box. */
  function light({ x, y, width, height }: Box) {
    let sum = 0
    let squares = 0
    for (let v = y; v < y + height; v++)
      for (let u = x; u < x + width; u++) {
        const value = Number(gray[v * W + u])
        sum += value
        squares += value * value
      }
    const mean = sum / (width * height)
    return { mean, spread: Math.sqrt(Math.max(0, squares / (width * height) - mean * mean)) }
  }
  /** A free box of this size that passes the test. */
  function place(width: number, height: number, accept: (box: Box) => boolean) {
    for (let i = 0; i < 300; i++) {
      const x = random.whole(12, W - 12 - width)
      const y = random.whole(12, H - 12 - height)
      const box = { x, y, width, height }
      if (free(box) && accept(box)) return box
    }
    return
  }

  if (kind === 'letter' || kind === 'word out' || kind === 'recolor') {
    const ink = inkOf(gray, W, H)
    const letters = kind === 'letter'
    const boxes = random.shuffled(
      pieces(letters ? ink : grown(ink, W, H), W, H).filter(({ width: w, height: h }) =>
        letters
          ? h >= 9 && h <= 34 && w / h >= 0.35 && w / h <= 0.85
          : h >= 9 && h <= 40 && w >= 2 * h && w <= 9 * h,
      ),
    )
    /** The colors of the ink and of the paper around a box. */
    function tones({ x, y, width, height }: Box): { ink: Color; paper: Color } | undefined {
      const around: number[] = []
      const inside: number[] = []
      for (let u = x; u < x + width; u++) {
        for (const v of [y - 3, y - 2, y + height + 1, y + height + 2]) around.push(v * W + u)
        for (let v = y; v < y + height; v++) if (ink[v * W + u]) inside.push(v * W + u)
      }
      const mean = around.reduce((sum, i) => sum + Number(gray[i]), 0) / around.length
      const spread = around.reduce((sum, i) => sum + (Number(gray[i]) - mean) ** 2, 0)
      if (inside.length < 12 || Math.sqrt(spread / around.length) > 25) return
      const color = (list: number[]): Color => [
        median(list.map((i) => Number(data[3 * i]))),
        median(list.map((i) => Number(data[3 * i + 1]))),
        median(list.map((i) => Number(data[3 * i + 2]))),
      ]
      return { ink: color(inside), paper: color(around) }
    }
    /** How much ink each pixel of a box has. */
    function inkIn(box: Box, colors: { ink: Color; paper: Color }): Mask {
      const mask = new Float32Array(box.width * box.height)
      for (let i = 0; i < mask.length; i++) {
        const at = 3 * ((box.y + Math.floor(i / box.width)) * W + box.x + (i % box.width))
        for (let c = 0; c < 3; c++) {
          const back = Number(colors.paper[c])
          const share = (back - Number(data[at + c])) / Math.max(20, back - Number(colors.ink[c]))
          mask[i] = Math.max(Number(mask[i]), Math.min(1, share))
        }
      }
      return { width: box.width, height: box.height, data: mask }
    }
    function erase({ x, y, width, height }: Box, color: Color) {
      const back = 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]
      for (let v = y - 2; v < y + height + 2; v++)
        for (let u = x - 2; u < x + width + 2; u++)
          if (Math.abs(Number(gray[v * W + u]) - back) >= 12) data.set(color, 3 * (v * W + u))
    }
    for (const box of boxes.slice(0, 60)) {
      const colors = free(box) ? tones(box) : undefined
      if (!colors) continue
      if (kind === 'recolor') {
        const mask = inkIn(box, colors)
        erase(box, colors.paper)
        stamp(page, box.x, box.y, mask, [200, 25, 35])
        return true
      }
      if (kind === 'word out') {
        erase(box, colors.paper)
        return true
      }
      // Another letter of the same page and size takes the place of this one.
      for (const other of boxes) {
        if (
          Math.abs(other.width - box.width) > 0.2 * box.width ||
          Math.abs(other.height - box.height) > 0.12 * box.height
        )
          continue
        const tone = other === box ? undefined : tones(other)
        if (!tone) continue
        const mask = inkIn(other, tone)
        let difference = 0
        const own = inkIn(box, colors)
        for (let y = 0; y < box.height; y++)
          for (let x = 0; x < box.width; x++)
            difference += Math.abs(
              Number(own.data[y * box.width + x]) -
                (x < mask.width && y < mask.height ? Number(mask.data[y * mask.width + x]) : 0),
            )
        const contrast = Math.abs(colors.paper[1] - colors.ink[1])
        if ((contrast * difference) / (box.width * box.height) < 28) continue
        erase(box, colors.paper)
        stamp(page, box.x, box.y, mask, colors.ink)
        return true
      }
    }
  }
  if (kind === 'word in') {
    const low = Math.max(9, Math.floor(H / 130))
    const mask = word(random.pick(words), random.whole(low, Math.max(low + 1, Math.floor(H / 75))))
    const box = place(mask.width, mask.height, (b) => light(b).spread <= (paper ? 7 : 22))
    if (!box) return false
    stamp(page, box.x, box.y, mask, light(box).mean > 110 ? [25, 25, 30] : [235, 235, 235])
    return true
  }
  if (kind === 'stamp') {
    const size = random.whole(Math.floor(H / 14), Math.floor(H / 7))
    const thick = Math.max(2, size / 40)
    const ring = (radius: number): Line[] =>
      Array.from({ length: 48 }, (_, i) => {
        const point = (k: number) => (2 * Math.PI * k) / 48
        return [
          radius * Math.cos(point(i)),
          radius * Math.sin(point(i)),
          radius * Math.cos(point(i + 1)),
          radius * Math.sin(point(i + 1)),
        ]
      })
    const high = size / 9
    const label = moved(
      lettering(random.pick(['PAID', 'COPY', 'VOID', 'SEEN']), high),
      -1.85 * high,
      -high / 2,
    )
    const lines = [
      ...ring(size / 2 - thick),
      ...ring(0.375 * size),
      ...turned(label, random.between(-25, 25)),
    ]
    const mask = strokes(moved(lines, size / 2, size / 2), thick, size, size)
    const color = random.pick<Color>([
      [180, 30, 40],
      [40, 60, 170],
      [40, 40, 45],
    ])
    const box = place(size, size, () => true)
    if (!box) return false
    stamp(page, box.x, box.y, mask, color, random.between(0.6, 0.9))
    return true
  }
  if (kind === 'line') {
    const long = random.whole(Math.floor(W / 25), Math.floor(W / 5))
    const rise = random.whole(-6, 7)
    const high = Math.abs(rise) + 8
    const top = 4 + Math.max(0, -rise)
    const mask = strokes([[3, top, long - 3, top + rise]], random.between(1.6, 3.4), long, high)
    const color = random.pick<Color>([
      [25, 25, 30],
      [30, 50, 160],
    ])
    const box = place(long, high, (b) => light(b).mean > 110)
    if (!box) return false
    stamp(page, box.x, box.y, mask, color, 0.92)
    return true
  }
  if (kind === 'tint') {
    const color = random.pick<Color>([
      [1, 1, 0.45],
      [1, 0.72, 0.72],
      [0.7, 1, 0.75],
      [0.8, 0.8, 0.8],
    ])
    const box = place(
      random.whole(Math.floor(W / 20), Math.floor(W / 6)),
      random.whole(Math.floor(H / 60), Math.floor(H / 25)),
      (b) => light(b).mean > 90,
    )
    if (!box) return false
    for (let y = box.y; y < box.y + box.height; y++)
      for (let x = box.x; x < box.x + box.width; x++)
        for (let c = 0; c < 3; c++) {
          const at = 3 * (y * W + x) + c
          data[at] = Number(data[at]) * Number(color[c])
        }
    return true
  }
  if (kind === 'patch') {
    const w = random.whole(Math.floor(W / 40), Math.floor(W / 12))
    const h = random.whole(Math.floor(H / 40), Math.floor(H / 12))
    let from = { x: 0, y: 0 }
    const box = place(w, h, ({ x, y }) => {
      from = { x: random.whole(12, W - 12 - w), y: random.whole(12, H - 12 - h) }
      let difference = 0
      for (let v = 0; v < h; v++)
        for (let u = 0; u < w; u++)
          difference += Math.abs(
            Number(gray[(from.y + v) * W + from.x + u]) - Number(gray[(y + v) * W + x + u]),
          )
      return difference / (w * h) > 28
    })
    if (!box) return false
    const old = data.slice()
    for (let v = 0; v < h; v++) {
      const start = 3 * ((from.y + v) * W + from.x)
      data.set(old.subarray(start, start + 3 * w), 3 * ((box.y + v) * W + box.x))
    }
    return true
  }
  return false
}

/** Change a copy of the picture in one to `most` places, and say where. */
export function changed(
  original: Picture,
  kinds: readonly string[],
  most: number,
  random: Random,
  paper: boolean,
): { picture: Picture; changes: Change[] } {
  const picture = copyOf(original)
  const changes: Change[] = []
  for (let left = random.whole(1, most + 1); left > 0; left--) {
    let kind = random.pick(kinds)
    if (kind === 'stamp' && changes.some((change) => change.kind === 'stamp'))
      kind = paper ? 'letter' : 'patch'
    const before = picture.data.slice()
    if (!edit(picture, kind, random, changes, paper)) continue
    let count = 0
    let [x1, y1, x2, y2] = [picture.width, picture.height, 0, 0]
    for (let y = 0, i = 0; y < picture.height; y++)
      for (let x = 0; x < picture.width; x++, i += 3)
        if (
          Math.abs(Number(picture.data[i]) - Number(before[i])) > 24 ||
          Math.abs(Number(picture.data[i + 1]) - Number(before[i + 1])) > 24 ||
          Math.abs(Number(picture.data[i + 2]) - Number(before[i + 2])) > 24
        ) {
          count++
          x1 = Math.min(x1, x)
          x2 = Math.max(x2, x + 1)
          y1 = Math.min(y1, y)
          y2 = Math.max(y2, y + 1)
        }
    // A change that a person cannot see is no question.
    if (count < 10) picture.data.set(before)
    else changes.push({ kind, x: x1, y: y1, width: x2 - x1, height: y2 - y1 })
  }
  return { picture, changes }
}
