import { middle } from './light.ts'
import { byte, type Small, side } from './small.ts'
import { curveOf } from './tones.ts'

/** Solve linear equations in place. Each row ends with its right side. */
function solve(rows: number[][]) {
  for (const [at, pivot] of rows.entries())
    for (const row of rows) {
      if (row === pivot) continue
      const share = Number(row[at]) / Number(pivot[at])
      for (let k = at; k < row.length; k++) row[k] = Number(row[k]) - share * Number(pivot[k])
    }
  return rows.map((row, i) => Number(row.at(-1)) / Number(row[i]))
}

/** What is left of `values` after the share of `u` and `v` that fits most cells. */
function restOf(values: Float32Array, u: Float32Array, v: Float32Array, present: Uint8Array) {
  const terms = [new Float32Array(values.length).fill(1), u, v, values]
  const rest = values.slice()
  let limit = 20
  for (let round = 0; round < 6; round++) {
    // Without other colors the share of a color is unknown. Keep it near 0 then.
    const rows = [0, 1, 2].map((i) => [0, 1, 2, 3].map((j) => (i === j ? 4 * values.length : 0)))
    rows[0]?.fill(1, 0, 1)
    for (let i = 0; i < values.length; i++) {
      if (!present[i]) continue
      const weight = 1 / (1 + (Number(rest[i]) / limit) ** 2) ** 2
      for (let r = 0; r < 3; r++) {
        const row = rows[r] ?? []
        const one = weight * Number(terms[r]?.[i])
        for (let c = 0; c < 4; c++) row[c] = Number(row[c]) + one * Number(terms[c]?.[i])
      }
    }
    const [base = 0, one = 0, two = 0] = solve(rows)
    for (let i = 0; i < values.length; i++)
      if (present[i]) rest[i] = Number(values[i]) - base - one * Number(u[i]) - two * Number(v[i])
    limit = 2 + 3 * middle(rest.map(Math.abs))
  }
  return rest
}

/** Separate places with color, and those among them that are gray in the other picture. */
function places(cells: Uint8Array, other: Uint8Array, across: number) {
  const left = cells.slice()
  const found = { all: 0, alone: 0 }
  for (let from = 0; from < cells.length; from++) {
    if (!left[from]) continue
    left[from] = 0
    const waiting = [from]
    let n = 0
    let both = 0
    for (let i = waiting.pop(); i !== undefined; i = waiting.pop()) {
      n++
      both += Number(other[i])
      for (let v = -2; v <= 2; v++)
        for (let u = -2; u <= 2; u++) {
          const next = i + v * across + u
          if (!left[next]) continue
          left[next] = 0
          waiting.push(next)
        }
    }
    if (n < 2) continue
    found.all++
    if (both < 0.1 * n) found.alone++
  }
  return found
}

export interface Tints {
  /** How much the color of a cell changed, where 1 is what the usual change of colors explains. */
  readonly strength: Float32Array
  /** The same number for cells with the same strong color. Zero for all others. */
  readonly group: Uint32Array
  /** Cells with a strong color in one of the pictures. */
  readonly strong: Uint8Array
  /** Red and blue of the second picture minus those of the first, with the same brightness. */
  readonly red: number
  readonly blue: number
  /** The picture that shows no colors although the other one has some: 1, 2 or 0 for none. */
  readonly gray: 0 | 1 | 2
}

/** Colors that changed more than those of the other cells. */
export function tintsOf({ across, down, colors }: Small): Tints {
  const cells = across * down
  const present = new Uint8Array(cells)
  const channels = Array.from({ length: 6 }, () => new Float32Array(cells))
  const [r1, g1, b1, r2, g2, b2] = channels as [
    Float32Array,
    Float32Array,
    Float32Array,
    Float32Array,
    Float32Array,
    Float32Array,
  ]
  const l1 = new Float32Array(cells)
  const l2 = new Float32Array(cells)
  // Red and blue without the brightness of the cell.
  const [u1, v1, u2, v2] = [l1.slice(), l1.slice(), l1.slice(), l1.slice()]
  let most = 0
  for (let i = 0, k = 0; i < cells; i++, k += 7) {
    const n = Number(colors[k + 6])
    if (!n) continue
    present[i] = 1
    for (let c = 0; c < 6; c++) (channels[c] as Float32Array)[i] = Number(colors[k + c]) / n
    const first = 0.299 * Number(r1[i]) + 0.587 * Number(g1[i]) + 0.114 * Number(b1[i])
    const second = 0.299 * Number(r2[i]) + 0.587 * Number(g2[i]) + 0.114 * Number(b2[i])
    l1[i] = first
    l2[i] = second
    u1[i] = Number(r1[i]) - first
    v1[i] = Number(b1[i]) - first
    u2[i] = Number(r2[i]) - second
    v2[i] = Number(b2[i]) - second
    most = Math.max(most, Math.abs(Number(u1[i])), Math.abs(Number(v1[i])))
    most = Math.max(most, Math.abs(Number(u2[i])), Math.abs(Number(v2[i])))
  }
  const strength = new Float32Array(cells)
  const group = new Uint32Array(cells)
  const strong = new Uint8Array(cells)
  if (most < 1) return { strength, group, strong, red: 0, blue: 0, gray: 0 }
  // The color of the paper, or of most of a photo.
  const usual = (values: Float32Array) => middle(values.filter((_, i) => present[i]))
  const color = (u: Float32Array, v: Float32Array, l: Float32Array) => {
    const red = Math.max(-30, Math.min(30, usual(u)))
    const blue = Math.max(-30, Math.min(30, usual(v)))
    const paper = Math.max(1, usual(l))
    // Ink on yellow paper is less yellow.
    const far = l.map((light, i) =>
      Math.hypot(Number(u[i]) - (red * light) / paper, Number(v[i]) - (blue * light) / paper),
    )
    return { red, blue, far }
  }
  const [one, two] = [color(u1, v1, l1), color(u2, v2, l2)]
  let plain = 0
  for (let i = 0; i < cells; i++) {
    if (!present[i]) continue
    if (Number(one.far[i]) > 24 || Number(two.far[i]) > 24) strong[i] = 1
    // Cells with nearly the same color.
    if (Number(one.far[i]) > 24)
      group[i] =
        1 +
        (Number(l1[i]) >> 4) * 1024 +
        ((Number(u1[i]) + 256) >> 4) * 32 +
        ((Number(v1[i]) + 256) >> 4)
    else plain++
  }
  if (plain < 200) {
    group.fill(0)
    strong.fill(0)
  }
  // Paper, ink and lamp change each channel in its own way. The cells without a strong color show it.
  const curve = (first: Float32Array, second: Float32Array) => {
    const bytes = (values: Float32Array) =>
      Uint8Array.from(values, (value, i) => (present[i] && !group[i] ? byte(value) : 0))
    return curveOf(bytes(first), bytes(second), 8, 12)
  }
  const [red, green, blue] = [curve(r1, r2), curve(g1, g2), curve(b1, b2)]
  const eu = new Float32Array(cells)
  const ev = new Float32Array(cells)
  for (let i = 0; i < cells; i++) {
    if (!present[i]) continue
    const r = Number(red[byte(Number(r1[i]))])
    const g = Number(green[byte(Number(g1[i]))])
    const b = Number(blue[byte(Number(b1[i]))])
    const l = 0.299 * r + 0.587 * g + 0.114 * b
    eu[i] = Number(u2[i]) - r + l
    ev[i] = Number(v2[i]) - b + l
  }
  for (let i = 0; i < cells; i++) {
    u1[i] = Number(u1[i]) - one.red
    v1[i] = Number(v1[i]) - one.blue
  }
  const du = restOf(eu, u1, v1, present)
  const dv = restOf(ev, u1, v1, present)
  const apart = du.map((value, i) => Math.hypot(value, Number(dv[i])))
  const noise = 5 + 2 * middle(apart, 0.9)
  for (let y = 0, i = 0; y < down; y++)
    for (let x = 0; x < across; x++, i++) {
      // Next to an edge a small shift changes the mean color.
      let edge = 0
      let light = 0
      for (let v = Math.max(0, y - 1); v <= Math.min(down - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(across - 1, x + 1); u++) {
          const j = v * across + u
          const other =
            Math.abs(Number(u1[j]) - Number(u1[i])) + Math.abs(Number(v1[j]) - Number(v1[i]))
          edge = Math.max(edge, other)
          light = Math.max(light, Math.abs(Number(l1[j]) - Number(l1[i])))
        }
      const usual = noise + 0.3 * edge + 0.1 * Number(one.far[i]) + 0.05 * light
      strength[i] = Number(apart[i]) / usual
    }
  // Many places with color that are all gray in the other picture: that one is a gray scan.
  const colored = (far: Float32Array) => present.map((is, i) => Number(is && Number(far[i]) > 7))
  const [first, second] = [colored(one.far), colored(two.far)]
  const inFirst = places(first, second, across)
  const inSecond = places(second, first, across)
  const loses = (one: typeof inFirst, other: typeof inFirst) =>
    one.alone > 4 && other.all < 0.3 * one.alone
  // A scan with strong colors of its own did not lose all color.
  const gray =
    loses(inSecond, inFirst) && !one.far.some((v) => v > 24)
      ? 1
      : loses(inFirst, inSecond) && !two.far.some((v) => v > 24)
        ? 2
        : 0
  if (gray) strength.fill(0)
  else {
    // Compression can dilute ink across cells. Count a weaker change when
    // nearby cells shifted in the same direction in the color plane.
    const supported = present.fill(0)
    for (let i = across; i < cells - across; i++) {
      const x = i % across
      if (!x || x === across - 1 || Number(strength[i]) < 1.4 || Number(strength[i]) >= 2) continue
      let votes = 0
      for (let v = -1; v <= 1; v++)
        for (let u = -1; u <= 1; u++) {
          const j = i + v * across + u
          if (j === i || Number(strength[j]) < 1.2) continue
          const dot = Number(du[i]) * Number(du[j]) + Number(dv[i]) * Number(dv[j])
          if (dot > 0.85 * Number(apart[i]) * Number(apart[j]))
            votes += Number(strength[j]) >= 2 ? 2 : 1
        }
      if (votes >= 2) supported[i] = 1
    }
    for (let i = 0; i < cells; i++) if (supported[i]) strength[i] = 2
  }
  return { strength, group, strong, red: two.red - one.red, blue: two.blue - one.blue, gray }
}

/** Index of the color cell that holds a pixel of the small copies. */
export const colorCell = (across: number, x: number, y: number) =>
  Math.floor(y / side) * across + Math.floor(x / side)
