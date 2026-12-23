import type { EngineImage, Tile } from '../../engine/types.ts'
import { type Picture, result } from '../../locate/match.ts'
import { colors, type Step } from '../step.ts'

/** One rounded side after a resize. A crop of empty sky is not a whole picture. */
export function sameShape(a: EngineImage, b: EngineImage) {
  const large = a.width + a.height >= b.width + b.height ? a : b
  const small = large === a ? b : a
  return (
    Math.abs(large.width * small.height - large.height * small.width) <=
    Math.max(large.width, large.height) / 2
  )
}

/** Compare the original channels before the matcher normalizes brightness and drops opacity.
 * For a resized gradient, fit a plane through all samples of each channel. */
export class Plain {
  readonly width: number
  readonly height: number
  readonly #channels: number
  readonly #opaque: number
  readonly #byte: boolean
  readonly #resized: boolean
  readonly #sums = new Float64Array(4 * 6)
  readonly #sample = new Float64Array(1)
  readonly #words = new Uint32Array(this.#sample.buffer)
  #check = 0
  #valid = true

  constructor(step: Step, resized: boolean) {
    this.#resized = resized
    const { image } = step
    this.width = image.width
    this.height = image.height
    this.#channels = colors(step).length
    this.#byte = image.type === 'uint8'
    this.#opaque = this.#byte ? 255 : image.type === 'uint16' ? 65535 : 1
    this.#valid =
      (this.#channels === 1 || this.#channels === 3) &&
      image.type !== 'uint64' &&
      image.type !== 'int64'
  }

  add({ x, y, width, height, channels, stride, data }: Tile) {
    if (!this.#valid) return
    const sums = this.#sums
    const jump = 255 / (this.width - 1) + 2
    for (let c = 0; c < 4; c++) {
      // Gray repeats across RGB. An absent alpha channel is opaque.
      const opaque = c === 3 && channels === this.#channels
      const offset = c === 3 ? channels - 1 : this.#channels === 1 ? 0 : c
      const at = c * 6
      const first =
        x === 0 && y === 0 ? (opaque ? this.#opaque : Number(data[offset])) : Number(sums[at])
      sums[at] = first
      if (opaque) continue
      let sum = Number(sums[at + 1]),
        across = Number(sums[at + 2]),
        down = Number(sums[at + 3])
      let squares = Number(sums[at + 4]),
        largest = Number(sums[at + 5])
      for (let j = 0; j < height; j++) {
        const dy = y + j - (this.height - 1) / 2
        let previous = Number(data[j * stride + offset])
        for (let i = 0, k = j * stride + offset; i < width; i++, k += channels) {
          const v = Number(data[k])
          // A byte ramp cannot jump more than its range divided by the
          // width plus rounding. Stop early on a textured image.
          if (!Number.isFinite(v) || (this.#resized && Math.abs(v - previous) > jump)) {
            this.#valid = false
            return
          }
          previous = v
          const d = v - first
          sum += d
          across += (x + i - (this.width - 1) / 2) * d
          down += dy * d
          squares += d * d
          largest = Math.max(largest, Math.abs(d))
          if (!this.#resized && d !== 0) {
            // Equal moments alone could hide a permutation of colors.
            this.#sample[0] = v
            this.#check =
              Math.imul(
                this.#check ^ Number(this.#words[0]) ^ ((j + y) * this.width + i + x),
                16777619,
              ) ^ Number(this.#words[1])
          }
        }
      }
      sums[at + 1] = sum
      sums[at + 2] = across
      sums[at + 3] = down
      sums[at + 4] = squares
      sums[at + 5] = largest
    }
  }

  // Centered x and y are orthogonal. Each slope uses the sum of the
  // squared distances of n samples, n * (length² - 1) / 12.
  #gradient(i: number) {
    const s = this.#sums,
      n = this.width * this.height
    const mean = Number(s[i + 1]) / n
    const slope = (sum: number, length: number) =>
      length === 1 ? 0 : (12 * sum) / (n * (length * length - 1))
    const x = slope(Number(s[i + 2]), this.width),
      y = slope(Number(s[i + 3]), this.height)
    const residual =
      (Number(s[i + 4]) - x * Number(s[i + 2]) - y * Number(s[i + 3])) / n - mean * mean
    return { center: Number(s[i]) + mean, x, y, residual }
  }

  agrees(other: Plain) {
    if (!this.#valid || !other.#valid) return false
    const equal = this.width === other.width && this.height === other.height
    if (equal && this.#check !== other.#check) return false
    for (let i = 0; i < 24; i += 6) {
      const a = this.#sums,
        b = other.#sums
      if (equal) {
        for (let j = i; j < i + 6; j++) if (a[j] !== b[j]) return false
      } else if (!a[i + 5] || !b[i + 5]) {
        if (a[i + 5] !== b[i + 5] || a[i] !== b[i]) return false
      } else {
        if (!this.#byte || !other.#byte) return false
        const p = this.#gradient(i),
          q = other.#gradient(i)
        // A resize can preserve the edges of the picture or the centers of
        // its end pixels. Compare the change across the same span in both.
        const matches = (inset: number) =>
          Math.abs(p.x * (this.width - inset) - q.x * (other.width - inset)) <= 1 &&
          Math.abs(p.y * (this.height - inset) - q.y * (other.height - inset)) <= 1
        if (
          p.residual > 0.35 ||
          q.residual > 0.35 ||
          Math.abs(p.center - q.center) > 0.5 ||
          !(matches(0) || matches(1))
        )
          return false
      }
    }
    return true
  }
}

export function straight(a: Picture, b: Picture) {
  const m = { a: b.width / a.width, b: 0, c: 0, d: b.height / a.height, tx: 0, ty: 0, g: 0, h: 0 }
  const found = result(a, b, { m, inside: 1, same: 1, share: 1, regions: [] }, false)
  found.reason = 'The pixels agree with the full pictures lined up edge to edge.'
  return found
}
