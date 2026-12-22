import type { SampleType } from '../../engine/types.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { digitsNote, measured } from '../shared/measured.ts'
import { reachOf, skippedNote } from '../shared/reach.ts'
import { readWindow, scratch } from '../shared/window.ts'
import {
  type Context,
  type NumberSamples,
  oneComponent,
  pixelImage,
  type Step,
  stepKey,
} from '../step.ts'

/** The part of a rectangle of samples that a kernel answers. */
interface Part {
  /** Size of the rectangle with its neighbours. It ends where the image ends. */
  readonly wide: number
  readonly tall: number
  /** Place of the answer in it. */
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

const none = 65535
const bins = 4096
/** 16 counts of 16 bits are added as 8 numbers of 32 bits. */
const words = 8

const words64 = new Uint32Array(2)
const number64 = new Float64Array(words64.buffer)
const words32 = new Uint32Array(1)
const number32 = new Float32Array(words32.buffer)
number64[0] = 1
const high = words64[1] ? 1 : 0

/** Buffers that every tile uses again. */
class Work {
  key = new Uint32Array(0)
  low = new Uint32Array(0)
  order = new Uint32Array(0)
  spare = new Uint32Array(0)
  bin = new Uint16Array(0)
  x = new Uint16Array(0)
  y = new Uint16Array(0)
  present = new Int32Array(0)
  /** Counts of each column in 16, 256 and 4096 bins. Segments of 16 bins lie together. */
  readonly columns = [new Uint16Array(0), new Uint16Array(0), new Uint16Array(0)]
  readonly start = new Uint32Array(bins + 1)
  readonly count = new Uint32Array(3 * 2048)

  fit(samples: number, wide: number, exact: boolean, sort: boolean, twice: boolean) {
    if (this.bin.length < samples) this.bin = new Uint16Array(samples)
    if (sort && this.key.length < samples) {
      this.key = new Uint32Array(samples)
      this.order = new Uint32Array(samples)
      this.spare = new Uint32Array(samples)
      this.x = new Uint16Array(samples)
      this.y = new Uint16Array(samples)
    }
    if (twice && this.low.length < samples) this.low = new Uint32Array(samples)
    if (this.present.length < wide) this.present = new Int32Array(wide)
    for (let tier = 0, size = 16; tier < 3; tier++, size *= 16)
      if ((this.columns[tier]?.length ?? 0) < wide * size && !(exact && tier === 2))
        this.columns[tier] = new Uint16Array(wide * size)
  }

  /** Sort `order` by 32-bit keys, 11 bits at a time. Equal keys keep their order. */
  sort(key: Uint32Array, length: number) {
    const { count } = this
    let { order, spare } = this
    count.fill(0)
    for (let i = 0; i < length; i++) {
      const value = key[order[i] ?? 0] ?? 0
      const a = value & 2047
      const b = 2048 + ((value >>> 11) & 2047)
      const c = 4096 + (value >>> 22)
      count[a] = (count[a] ?? 0) + 1
      count[b] = (count[b] ?? 0) + 1
      count[c] = (count[c] ?? 0) + 1
    }
    for (let base = 0, shift = 0; shift < 33; base += 2048, shift += 11) {
      let sum = 0
      let most = 0
      for (let i = base; i < base + 2048; i++) {
        const found = count[i] ?? 0
        count[i] = sum
        sum += found
        if (found > most) most = found
      }
      if (most === length) continue
      for (let i = 0; i < length; i++) {
        const at = order[i] ?? 0
        const digit = base + (((key[at] ?? 0) >>> shift) & 2047)
        const to = count[digit] ?? 0
        count[digit] = to + 1
        spare[to] = at
      }
      const sorted = spare
      spare = order
      order = sorted
    }
    this.order = order
    this.spare = spare
  }

  /** Put the samples that are present in rising order, and give their number. */
  rank(samples: Float64Array, length: number, twice: boolean) {
    const { key, low, order } = this
    let found = 0
    for (let i = 0; i < length; i++) {
      const sample = samples[i] ?? 0
      if (Number.isNaN(sample)) continue
      order[found++] = i
      let bits: number
      let rest = 0
      if (twice) {
        // Adding zero makes the two zeros equal.
        number64[0] = sample + 0
        bits = words64[high] ?? 0
        rest = words64[1 - high] ?? 0
      } else {
        number32[0] = sample + 0
        bits = words32[0] ?? 0
      }
      // Bits of a float rise with its value, and fall with it below zero.
      const negative = bits >>> 31
      key[i] = negative ? ~bits : bits | 0x80000000
      if (twice) low[i] = negative ? ~rest : rest
    }
    if (twice) this.sort(low, found)
    this.sort(key, found)
    return found
  }
}

/**
 * The counts of the columns around one pixel, for 16 segments or fewer at a time. A segment is only
 * brought up to date when the median lies in it.
 */
class Around {
  readonly counts: Uint16Array
  readonly #sums: Int32Array
  readonly #last: Int32Array
  #columns: Int32Array = new Int32Array(0)
  #wide = 0
  constructor(segments: number) {
    this.counts = new Uint16Array(16 * segments)
    this.#sums = new Int32Array(this.counts.buffer)
    this.#last = new Int32Array(segments)
  }
  use(columns: Uint16Array, wide: number) {
    this.#columns = new Int32Array(columns.buffer)
    this.#wide = wide
  }
  startRow() {
    this.#last.fill(-1_000_000)
  }
  /** Move a segment to the columns `x - reach` up to and including `x + reach`. */
  move(segment: number, x: number, reach: number) {
    const last = this.#last[segment] ?? 0
    if (last === x) return
    this.#last[segment] = x
    const sums = this.#sums
    const p = this.#columns
    const wide = this.#wide
    const s = segment * words
    const base = s * wide
    const from = x - reach < 0 ? 0 : x - reach
    const to = x + reach >= wide ? wide - 1 : x + reach
    let a = 0
    let b = 0
    let c = 0
    let d = 0
    let e = 0
    let f = 0
    let g = 0
    let h = 0
    let first = from
    if (2 * (x - last) <= to - from) {
      a = sums[s] ?? 0
      b = sums[s + 1] ?? 0
      c = sums[s + 2] ?? 0
      d = sums[s + 3] ?? 0
      e = sums[s + 4] ?? 0
      f = sums[s + 5] ?? 0
      g = sums[s + 6] ?? 0
      h = sums[s + 7] ?? 0
      first = last + reach + 1
      const end = base + from * words
      for (let o = base + Math.max(0, last - reach) * words; o < end; o += words) {
        a -= p[o] ?? 0
        b -= p[o + 1] ?? 0
        c -= p[o + 2] ?? 0
        d -= p[o + 3] ?? 0
        e -= p[o + 4] ?? 0
        f -= p[o + 5] ?? 0
        g -= p[o + 6] ?? 0
        h -= p[o + 7] ?? 0
      }
    }
    const end = base + to * words
    for (let o = base + first * words; o <= end; o += words) {
      a += p[o] ?? 0
      b += p[o + 1] ?? 0
      c += p[o + 2] ?? 0
      d += p[o + 3] ?? 0
      e += p[o + 4] ?? 0
      f += p[o + 5] ?? 0
      g += p[o + 6] ?? 0
      h += p[o + 7] ?? 0
    }
    sums[s] = a
    sums[s + 1] = b
    sums[s + 2] = c
    sums[s + 3] = d
    sums[s + 4] = e
    sums[s + 5] = f
    sums[s + 6] = g
    sums[s + 7] = h
  }
}

/** Add or take away one row of samples. */
function addRow(
  { bin, present, columns: [coarse, middle, fine] }: Work,
  start: number,
  wide: number,
  by: 1 | -1,
  deep: boolean,
) {
  if (!coarse || !middle || !fine) return
  for (let x = 0; x < wide; x++) {
    const found = bin[start + x] ?? 0
    if (found === none) continue
    present[x] = (present[x] ?? 0) + by
    const a = x * 16 + (found >> 8)
    const b = ((found >> 8) * wide + x) * 16 + ((found >> 4) & 15)
    coarse[a] = (coarse[a] ?? 0) + by
    middle[b] = (middle[b] ?? 0) + by
    if (!deep) continue
    const c = ((found >> 4) * wide + x) * 16 + (found & 15)
    fine[c] = (fine[c] ?? 0) + by
  }
}

/**
 * A median whose cost hardly depends on the radius. Each column keeps counts of its samples in 16, 256
 * and 4096 bins. Whole numbers with a small range have a bin for each value. Other samples are
 * sorted once for the whole rectangle, and the last few of a bin are compared by their position.
 */
class Counting {
  readonly #work = new Work()
  readonly #around = [new Around(1), new Around(16), new Around(256)] as const

  run(
    samples: Float64Array,
    { wide, tall, left, top, width, height }: Part,
    reachX: number,
    reachY: number,
    /** Samples need more digits than float32 has. */
    twice: boolean,
    output: NumberSamples,
  ) {
    const work = this.#work
    const [coarse, middle, fine] = this.#around
    const size = wide * tall
    let least = Number.POSITIVE_INFINITY
    let most = Number.NEGATIVE_INFINITY
    let whole = true
    for (let i = 0; i < size; i++) {
      const sample = samples[i] ?? 0
      if (sample < least) least = sample
      if (sample > most) most = sample
      if (sample % 1 !== 0 && !Number.isNaN(sample)) whole = false
    }
    const exact = whole && most - least < bins
    const deep = !(exact && most - least < 256)
    work.fit(size, wide, !deep, !exact, twice && !exact)
    const { bin, x: columnOf, y: rowOf, start, present } = work
    if (exact) {
      const scale = deep ? 1 : 16
      for (let i = 0; i < size; i++) {
        const sample = samples[i] ?? 0
        bin[i] = Number.isNaN(sample) ? none : (sample - least) * scale
      }
    } else {
      bin.fill(none, 0, size)
      const found = work.rank(samples, size, twice)
      const { order } = work
      for (let b = 0, i = 0; b < bins; b++) {
        start[b] = i
        for (const end = Math.floor(((b + 1) * found) / bins); i < end; i++) {
          const at = order[i] ?? 0
          const y = Math.floor(at / wide)
          bin[at] = b
          rowOf[i] = y
          columnOf[i] = at - y * wide
        }
      }
    }
    const { order } = work
    present.fill(0, 0, wide)
    work.columns.forEach((columns, tier) => {
      if (tier < 2 || deep) columns.fill(0, 0, wide * 16 ** (tier + 1))
      this.#around[tier]?.use(columns, wide)
    })
    const a = coarse.counts
    const b = middle.counts
    const c = fine.counts

    /** The sample with `rank` smaller ones around it. */
    const pick = (rank: number, x: number, y: number): number => {
      let want = rank
      let at = 0
      let count = a[0] ?? 0
      while (want >= count) {
        want -= count
        count = a[++at] ?? 0
      }
      middle.move(at, x, reachX)
      at *= 16
      count = b[at] ?? 0
      while (want >= count) {
        want -= count
        count = b[++at] ?? 0
      }
      if (!deep) return least + at
      fine.move(at, x, reachX)
      at *= 16
      count = c[at] ?? 0
      while (want >= count) {
        want -= count
        count = c[++at] ?? 0
      }
      if (exact) return least + at
      const firstX = x - reachX
      const firstY = y - reachY
      let i = (start[at] ?? 0) - 1
      while (want >= 0) {
        i++
        const inside =
          ((columnOf[i] ?? 0) - firstX) >>> 0 <= 2 * reachX &&
          ((rowOf[i] ?? 0) - firstY) >>> 0 <= 2 * reachY
        if (inside) want--
      }
      return samples[order[i] ?? 0] ?? 0
    }

    for (let y = Math.max(0, top - reachY); y < Math.min(tall, top + reachY); y++)
      addRow(work, y * wide, wide, 1, deep)
    for (let row = 0, to = 0; row < height; row++) {
      const y = top + row
      if (y + reachY < tall) addRow(work, (y + reachY) * wide, wide, 1, deep)
      if (row && y - reachY > 0) addRow(work, (y - reachY - 1) * wide, wide, -1, deep)
      coarse.startRow()
      middle.startRow()
      fine.startRow()
      let count = 0
      for (let x = Math.max(0, left - reachX); x < Math.min(wide, left + reachX); x++)
        count += present[x] ?? 0
      for (let x = left; x < left + width; x++, to++) {
        if (x + reachX < wide) count += present[x + reachX] ?? 0
        if (x > left && x > reachX) count -= present[x - reachX - 1] ?? 0
        if (bin[y * wide + x] === none) {
          output[to] = Number.NaN
          continue
        }
        coarse.move(0, x, reachX)
        const half = count >> 1
        output[to] = count % 2 ? pick(half, x, y) : (pick(half - 1, x, y) + pick(half, x, y)) / 2
      }
    }
  }
}

/** The median of the samples that are present among up to nine. */
function few(list: Float64Array, length: number) {
  for (let i = 1; i < length; i++) {
    const value = list[i] ?? 0
    let to = i
    for (; to > 0 && (list[to - 1] ?? 0) > value; to--) list[to] = list[to - 1] ?? 0
    list[to] = value
  }
  const half = length >> 1
  return length % 2 ? (list[half] ?? 0) : ((list[half - 1] ?? 0) + (list[half] ?? 0)) / 2
}

/** The median of 3 by 3 samples, with 19 comparisons and no counting. */
function three(
  samples: Float64Array,
  { wide, tall, left, top, width, height }: Part,
  holes: boolean,
  output: NumberSamples,
) {
  const { min, max } = Math
  const list = new Float64Array(9)
  for (let row = 0, to = 0; row < height; row++)
    for (let x = left, at = (top + row) * wide + left; x < left + width; x++, at++, to++) {
      const y = top + row
      if (holes || x === 0 || y === 0 || x === wide - 1 || y === tall - 1) {
        if (Number.isNaN(samples[at])) {
          output[to] = Number.NaN
          continue
        }
        let found = 0
        for (let j = max(0, y - 1); j <= min(tall - 1, y + 1); j++)
          for (let i = max(0, x - 1); i <= min(wide - 1, x + 1); i++) {
            const value = samples[j * wide + i] ?? 0
            if (!Number.isNaN(value)) list[found++] = value
          }
        output[to] = few(list, found)
        continue
      }
      const a = samples[at - wide - 1] ?? 0
      const b = samples[at - wide] ?? 0
      const c = samples[at - wide + 1] ?? 0
      const d = samples[at - 1] ?? 0
      const e = samples[at] ?? 0
      const f = samples[at + 1] ?? 0
      const g = samples[at + wide - 1] ?? 0
      const h = samples[at + wide] ?? 0
      const i = samples[at + wide + 1] ?? 0
      // Sort each row. The median is the median of three: the largest of the smallest, the median
      // of the middle ones, and the smallest of the largest.
      const ab = min(a, b)
      const AB = max(a, b)
      const de = min(d, e)
      const DE = max(d, e)
      const gh = min(g, h)
      const GH = max(g, h)
      const low = max(min(ab, c), min(de, f), min(gh, i))
      const top3 = min(max(AB, c), max(DE, f), max(GH, i))
      const p = max(ab, min(AB, c))
      const q = max(de, min(DE, f))
      const r = max(gh, min(GH, i))
      const mid = max(min(p, q), min(max(p, q), r))
      output[to] = max(min(low, mid), min(max(low, mid), top3))
    }
}

const small = /^u?int(?:8|16)$/u

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const chosen = measured(input, values, context)
  const { image, component, range, step: from } = chosen
  const radius = Number(values.radius)
  const [reachX, reachY] = reachOf(radius, input.layout)
  const skipped = !reachX && !reachY
  const notes = skipped ? [skippedNote(context, 'radius', radius)] : digitsNote(image, context)
  if (skipped && from.components.length === 1) return { ...from, notes: [...from.notes, ...notes] }
  const narrow = small.test(image.type) || image.type === 'float32'
  const type: SampleType = narrow ? 'float32' : 'float64'
  const read = scratch()
  const counting = new Counting()
  const made = pixelImage(
    context,
    image,
    {
      key: stepKey(input, context, values),
      type,
      kind: 'values',
      keep: true,
      reach: [reachX, reachY],
      scratch: 64,
    },
    (tile, area, output) => {
      const { samples, holes } = readWindow(tile, tile, chosen, 0, 0, read)
      const part = {
        wide: tile.width,
        tall: tile.height,
        left: area.x - tile.x,
        top: area.y - tile.y,
        width: area.width,
        height: area.height,
      }
      if (reachX === 1 && reachY === 1) three(samples, part, holes, output)
      else counting.run(samples, part, reachX, reachY, !narrow, output)
    },
  )
  const result = oneComponent(from, made, { ...component, missing: [] }, range)
  return { ...result, notes: [...result.notes, ...notes] }
}
