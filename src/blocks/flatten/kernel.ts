import { invalidInput } from '../../errors.ts'
import type { Matrix } from '../../locate/fit.ts'
import { isObject } from '../other.ts'
import { Finding } from '../shared/findings.ts'
import { Page, page } from '../shared/page.ts'
import { Warp, warp } from '../shared/page-warp.ts'
import { type Connect, derived, given, stepKey } from '../step.ts'

interface Point {
  x: number
  y: number
}

// Look for a light sheet surrounded by a darker surface. Each diagonal
// gives one extreme point. Check the contrast along all four proposed edges.
function detect({ width, height, data, scale }: Page) {
  if (Math.min(width, height) < 32) return []
  const bins = new Uint32Array(256)
  let rim = 0
  for (let y = 0, k = 0; y < height; y++)
    for (let x = 0; x < width; x++, k++) {
      const v = data[k] ?? 0
      bins[v] = (bins[v] ?? 0) + 1
      if (!x || !y || x === width - 1 || y === height - 1) rim += v
    }
  rim /= 2 * (width + height) - 4
  let white = 255,
    sum = 0
  while (white > 0) {
    sum += bins[white] ?? 0
    if (sum > width * height * 0.15) break
    white--
  }
  if (white - rim < 45) return []
  const threshold = (white + rim) / 2
  const extremes = new Float64Array(4).fill(-Infinity)
  const corners = Array.from({ length: 4 }, () => ({ x: 0, y: 0 }))
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      if (
        (data[i] ?? 0) < threshold ||
        (data[i - 1] ?? 0) < threshold ||
        (data[i + 1] ?? 0) < threshold ||
        (data[i - width] ?? 0) < threshold ||
        (data[i + width] ?? 0) < threshold
      )
        continue
      for (let j = 0; j < 4; j++) {
        const dx = j === 0 || j === 3 ? -1 : 1,
          dy = j < 2 ? -1 : 1
        const value = x * dx + y * dy
        const corner = corners[j]
        if (corner && value > (extremes[j] ?? 0)) {
          extremes[j] = value
          corner.x = x + 0.5 + dx * 1.5
          corner.y = y + 0.5 + dy * 1.5
        }
      }
    }
  for (const [i, p] of corners.entries()) {
    const q = corners[(i + 1) % 4]
    if (!q) return []
    const dx = q.x - p.x,
      dy = q.y - p.y
    const length = Math.hypot(dx, dy)
    if (length < 0.25 * Math.min(width, height)) return []
    const sample = (x: number, y: number) =>
      x >= 0 && x < width && y >= 0 && y < height
        ? (data[Math.floor(y) * width + Math.floor(x)] ?? 0)
        : rim
    let edges = 0
    for (let j = 1; j < 40; j++) {
      const x = p.x + (dx * j) / 40,
        y = p.y + (dy * j) / 40
      const a = (-3 * dy) / length,
        b = (3 * dx) / length
      if (sample(x + a, y + b) - sample(x - a, y - b) > 30) edges++
    }
    if (edges < 30) return []
  }
  return corners.map(({ x, y }) => ({ x: x * scale, y: y * scale }))
}

// Solve the map from the output rectangle to the four source edges.
// All four turns must be clockwise. A near pole would make a tile unbounded.
function project(points: Point[], w: number, h: number): Matrix | undefined {
  const [a, b, c, d] = points
  if (!a || !b || !c || !d) return
  for (const [i, p] of points.entries()) {
    const q = points[(i + 1) % 4],
      r = points[(i + 2) % 4]
    if (
      !q ||
      !r ||
      p.x < 0 ||
      p.y < 0 ||
      p.x > w ||
      p.y > h ||
      (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x) < 0.001 * w * h
    )
      return
  }
  const x = b.x - c.x,
    y = b.y - c.y,
    u = d.x - c.x,
    v = d.y - c.y
  const dx = a.x - b.x + c.x - d.x,
    dy = a.y - b.y + c.y - d.y
  const det = x * v - y * u
  const g = (dx * v - dy * u) / det,
    hp = (x * dy - y * dx) / det
  const min = Math.min(1, 1 + g, 1 + hp, 1 + g + hp)
  if (!(min * 5 >= Math.max(1, 1 + g, 1 + hp, 1 + g + hp))) return
  return {
    a: ((1 + g) * b.x - a.x) / w,
    b: ((1 + hp) * d.x - a.x) / h,
    tx: a.x,
    c: ((1 + g) * b.y - a.y) / w,
    d: ((1 + hp) * d.y - a.y) / h,
    ty: a.y,
    g: g / w,
    h: hp / h,
  }
}

export const connect: Connect = (input, values, context) => {
  const key = stepKey(input, context, values)
  const { width, height } = input.image
  const supplied = Array.isArray(values.corners)
    ? values.corners.filter(isObject).map((p) => ({ x: Number(p.x), y: Number(p.y) }))
    : undefined
  const fit = derived(
    context,
    key + '/corners',
    supplied ? [] : [page(context, input)],
    ([v]) => {
      const points = supplied ?? detect(given(v, Page))
      const matrix = project(points, width, height)
      if (!matrix) {
        if (supplied)
          throw invalidInput(
            'Give four distinct corners inside the image, clockwise from top left. Use a convex page with less perspective.',
          )
        return new Warp(
          new Finding('No clear page outline', [
            {
              kind: 'corners',
              text: 'Page unchanged. Give flatten four corners clockwise from top left.',
            },
          ]),
        )
      }
      const text = points.map((p) => '(' + p.x + ', ' + p.y + ')').join(' ')
      return new Warp(
        new Finding(
          'Corners clockwise from top left: ' + text,
          supplied
            ? []
            : [
                {
                  kind: 'corners',
                  text: 'Check the four edges. A light rectangle can look like a page.',
                },
              ],
        ),
        matrix,
      )
    },
    1024,
  )
  return warp(input, key, context, fit)
}
