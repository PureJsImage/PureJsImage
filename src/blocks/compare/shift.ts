import { byte, type Light, middle } from './light.ts'
import { type Small, side } from './small.ts'

/** Side of a block with one shift, in pixels of the small copies. */
const block = 32

interface Gray {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
}

/** How far the first picture lies from its place in each block, in pixels. */
export interface Shift {
  readonly x: Float32Array
  readonly y: Float32Array
  readonly columns: number
  readonly rows: number
}

function half({ data, width, height }: Gray): Gray {
  const wide = width >> 1
  const tall = height >> 1
  const out = new Uint8Array(wide * tall)
  for (let y = 0, i = 0; y < tall; y++)
    for (let x = 0, k = 2 * y * width; x < wide; x++, i++, k += 2)
      out[i] =
        (Number(data[k]) +
          Number(data[k + 1]) +
          Number(data[k + width]) +
          Number(data[k + width + 1]) +
          2) >>
        2
  return { data: out, width: wide, height: tall }
}

/** Squared differences of each block at each position up to `reach` pixels around the known one. */
function errorsOf(
  a: Gray,
  b: Gray,
  size: number,
  { x, y, columns, rows }: Shift,
  { gain, offset }: Light,
  across: number,
  reach: number,
) {
  const { width, height } = a
  const wide = 2 * reach + 1
  const errors = new Float64Array(columns * rows * wide * wide)
  // Every second row is enough for the large blocks.
  const step = size > 16 ? 2 : 1
  const last = gain.length / across - 1
  for (let row = 0, i = 0, k = 0; row < rows; row++)
    for (let column = 0; column < columns; column++, i++) {
      const cell =
        Math.min(last, (row * block) / side + 2) * across +
        Math.min(across - 1, (column * block) / side + 2)
      const slope = Number(gain[cell])
      const more = Number(offset[cell])
      const dx = Math.round(Number(x[i]))
      const dy = Math.round(Number(y[i]))
      const left = Math.max(0, column * size, reach - dx)
      const right = Math.min(width, (column + 1) * size, width - reach - dx)
      const top = Math.max(0, row * size, reach - dy)
      const bottom = Math.min(height, (row + 1) * size, height - reach - dy)
      for (let v = -reach; v <= reach; v++)
        for (let u = -reach; u <= reach; u++, k++) {
          let sum = 0
          for (let line = top; line < bottom; line += step)
            for (
              let p = line * width + left,
                q = p + (dy + v) * width + dx + u,
                end = p + right - left;
              p < end;
              p++, q++
            ) {
              const d = Number(b.data[p]) - slope * Number(a.data[q]) - more
              sum += d * d
            }
          errors[k] = sum
        }
    }
  return errors
}

/** Mean of each block and its neighbors. Blocks that know nothing follow the others. */
function smooth(values: Float32Array, trust: Float32Array, columns: number, rows: number) {
  // A block with much detail is right, but not more so than one with enough.
  const enough = middle(trust, 0.7) / 3 + 1
  let sum = 0
  let all = 1e-9
  for (let i = 0; i < values.length; i++) {
    const sure = Number(trust[i]) / (Number(trust[i]) + enough)
    trust[i] = sure
    sum += Number(values[i]) * sure
    all += sure
  }
  const least = 0.02
  const usual = sum / all
  const out = new Float32Array(values.length)
  for (let row = 0, i = 0; row < rows; row++)
    for (let column = 0; column < columns; column++, i++) {
      let sum = least * usual
      let n = least
      for (let v = Math.max(0, row - 1); v <= Math.min(rows - 1, row + 1); v++)
        for (let u = Math.max(0, column - 1); u <= Math.min(columns - 1, column + 1); u++) {
          const j = v * columns + u
          const sure = Number(trust[j]) * (j === i ? 4 : 1)
          sum += Number(values[j]) * sure
          n += sure
        }
      out[i] = sum / n
    }
  return out
}

/** Look for a better position of each block near the known one. */
function search(
  a: Gray,
  b: Gray,
  size: number,
  known: Shift,
  light: Light,
  across: number,
  reach: number,
  near: number,
): Shift {
  const { columns, rows } = known
  const wide = 2 * reach + 1
  const tries = wide * wide
  const errors = errorsOf(a, b, size, known, light, across, reach)
  const x = new Float32Array(columns * rows)
  const y = new Float32Array(columns * rows)
  const sureX = new Float32Array(columns * rows)
  const sureY = new Float32Array(columns * rows)
  const total = new Float64Array(tries)
  // Between two positions, from a parabola through three of them.
  const fine = (at: number, best: number, step: number) => {
    if (at === 0 || at === wide - 1) return 0
    const before = Number(total[best - step])
    const after = Number(total[best + step])
    const bend = Math.max(1, before - 2 * Number(total[best]) + after)
    return Math.max(-0.5, Math.min(0.5, (before - after) / (2 * bend)))
  }
  // Every position fits empty paper, and a line fits anywhere along itself. Neighbors know better.
  const sure = (first: number, best: number, step: number) => {
    let sum = 0
    for (let j = 0; j < wide; j++) sum += Number(total[first + j * step])
    return Math.max(0, sum / wide - 1.1 * Number(total[best]))
  }
  for (let row = 0, i = 0; row < rows; row++)
    for (let column = 0; column < columns; column++, i++) {
      total.fill(0)
      for (let v = Math.max(0, row - near); v <= Math.min(rows - 1, row + near); v++)
        for (let u = Math.max(0, column - near); u <= Math.min(columns - 1, column + near); u++)
          for (let k = 0, j = (v * columns + u) * tries; k < tries; k++, j++)
            total[k] = Number(total[k]) + Number(errors[j])
      let best = 0
      for (let k = 0; k < tries; k++) if (Number(total[k]) < Number(total[best])) best = k
      const u = best % wide
      const v = Math.floor(best / wide)
      x[i] = Math.round(Number(known.x[i])) + u - reach + fine(u, best, 1)
      y[i] = Math.round(Number(known.y[i])) + v - reach + fine(v, best, wide)
      sureX[i] = sure(v * wide, best, 1)
      sureY[i] = sure(u, best, wide)
    }
  return {
    x: smooth(x, sureX, columns, rows),
    y: smooth(y, sureY, columns, rows),
    columns,
    rows,
  }
}

/** Paper bends and a lens is not perfect. Find the small shift that is left in each block. */
export function shiftOf(small: Small, light: Light): Shift {
  const { width, height, across } = small
  const columns = Math.ceil(width / block)
  const rows = Math.ceil(height / block)
  const a = { data: small.a, width, height }
  const b = { data: small.b, width, height }
  const none = new Float32Array(columns * rows)
  const start = { x: none, y: none, columns, rows }
  const rough = search(half(a), half(b), block / 2, start, light, across, 3, 1)
  for (let i = 0; i < none.length; i++) {
    rough.x[i] = 2 * Number(rough.x[i])
    rough.y[i] = 2 * Number(rough.y[i])
  }
  return search(a, b, block, rough, light, across, 2, 0)
}

/** A value between the middles of four neighbors. */
function between(values: Float32Array, columns: number, rows: number, x: number, y: number) {
  const u = Math.max(0, Math.min(columns - 1, x))
  const v = Math.max(0, Math.min(rows - 1, y))
  const i = Math.floor(u)
  const j = Math.floor(v)
  const right = u - i
  const low = v - j
  const k = j * columns + i
  const next = i + 1 < columns ? 1 : 0
  const below = j + 1 < rows ? columns : 0
  return (
    (Number(values[k]) * (1 - right) + Number(values[k + next]) * right) * (1 - low) +
    (Number(values[k + below]) * (1 - right) + Number(values[k + below + next]) * right) * low
  )
}

/** The first picture with the light and the position of the second. */
export function follow(small: Small, { gain, offset }: Light, shift: Shift) {
  const { width, height, across, down, a } = small
  const out = new Uint8Array(width * height)
  const { x, y, columns, rows } = shift
  for (let row = 0; row < height; row++) {
    const v = (row + 0.5) / block - 0.5
    const r = (row + 0.5) / side - 0.5
    let [dx, dy, slope, more] = [0, 0, 0, 0]
    // The values at the ends of one straight piece of 8 pixels at a time.
    for (let left = -side; left < width; left += side) {
      const u = (left + side + 0.5) / block - 0.5
      const c = (left + side + 0.5) / side - 0.5
      const nextX = between(x, columns, rows, u, v)
      const nextY = between(y, columns, rows, u, v)
      const nextSlope = between(gain, across, down, c, r)
      const nextMore = between(offset, across, down, c, r)
      for (let column = Math.max(0, left); column < Math.min(width, left + side); column++) {
        const t = (column - left) / side
        const fromX = column + dx + (nextX - dx) * t
        const fromY = row + dy + (nextY - dy) * t
        if (fromX < -0.75 || fromY < -0.75 || fromX > width - 0.25 || fromY > height - 0.25)
          continue
        const sx = Math.max(0, Math.min(width - 1.001, fromX))
        const sy = Math.max(0, Math.min(height - 1.001, fromY))
        const i = Math.floor(sx)
        const j = Math.floor(sy)
        const right = sx - i
        const low = sy - j
        const k = j * width + i
        const p = Number(a[k])
        const q = Number(a[k + 1])
        const m = Number(a[k + width])
        const n = Number(a[k + width + 1])
        if (!p || !q || !m || !n) continue
        const value =
          (p * (1 - right) + q * right) * (1 - low) + (m * (1 - right) + n * right) * low
        out[row * width + column] = byte(
          value * (slope + (nextSlope - slope) * t) + more + (nextMore - more) * t,
        )
      }
      dx = nextX
      dy = nextY
      slope = nextSlope
      more = nextMore
    }
  }
  return out
}
