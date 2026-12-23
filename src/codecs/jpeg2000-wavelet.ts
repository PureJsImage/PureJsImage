import { invalidInput } from '../errors.ts'

export interface Jpeg2000ResolutionCoefficients {
  readonly x0: number
  readonly y0: number
  readonly width: number
  readonly height: number
  readonly values: Float32Array
}

const alpha = -1.586134342059924
const beta = -0.052980118572961
const gamma = 0.882911075530934
const delta = 0.443506852043971
const scale = 1.230174104914001
// Low samples take the even steps and high samples the odd ones.
const lifts = [delta, gamma, beta, alpha] as const

// Four mirrored samples on each side of a row give every step its neighbors.
const padding = 4

/**
 * Lift one row into `line`, from its low samples in `low` and the high ones that lie in the row already.
 * All four steps run together, each rounded to 32 bits as if it had been stored.
 */
const synthesizeRow = (
  low: Float32Array,
  source: number,
  stride: number,
  values: Float32Array,
  start: number,
  width: number,
  lowX: number,
  line: Float32Array,
): void => {
  const end = padding + width
  for (let at = padding + lowX; at < end; at += 2, source += stride)
    line[at] = Number(low[source]) * scale
  for (let at = padding + (lowX ^ 1), x = start + (lowX ^ 1); at < end; at += 2, x += 2)
    line[at] = Number(values[x]) / scale
  const period = 2 * width - 2
  for (let away = 1; away <= padding; away += 1) {
    const left = away % period
    const right = (width - 1 + away) % period
    line[padding - away] = Number(line[padding + (left < width ? left : period - left)])
    line[padding + width - 1 + away] = Number(
      line[padding + (right < width ? right : period - right)],
    )
  }
  let at = lowX ? 1 : 2
  let high = Number(line[at - 1])
  let first = 0
  let second = 0
  let third = 0
  for (; at < end + 3; at += 2) {
    const nextHigh = Number(line[at + 1])
    const nextFirst = Math.fround(Number(line[at]) - delta * (high + nextHigh))
    const nextSecond = Math.fround(high - gamma * (first + nextFirst))
    const nextThird = Math.fround(first - beta * (second + nextSecond))
    if (at > 3) line[at - 3] = second - alpha * (third + nextThird)
    if (at > 1) line[at - 2] = nextThird
    high = nextHigh
    first = nextFirst
    second = nextSecond
    third = nextThird
  }
}

const liftWholeSamples = (
  values: Float32Array,
  start: number,
  end: number,
  parity: number,
  low: boolean,
): void => {
  for (let index = start + parity; index < end; index += 2) {
    const before = Number(values[index > start ? index - 1 : index + 1])
    const after = Number(values[index + 1 < end ? index + 1 : index - 1])
    values[index] = low
      ? Number(values[index]) - ((before + after + 2) >> 2)
      : Number(values[index]) + ((before + after) >> 1)
  }
}

/**
 * The four steps for four rows at once, on a low row `row` and the three rows above it. A step reads
 * what the step before it has just made, rounded to 32 bits as if it had been stored.
 */
const liftFourRows = (values: Float32Array, row: number, width: number): void => {
  const below = row + width
  const one = row - width
  const two = one - width
  const three = two - width
  const four = three - width
  for (let x = 0; x < width; x += 1) {
    const high = Number(values[one + x])
    const low = Number(values[two + x])
    const first = Math.fround(Number(values[row + x]) - delta * (high + Number(values[below + x])))
    const second = Math.fround(high - gamma * (low + first))
    const before = Number(values[three + x])
    const third = Math.fround(low - beta * (before + second))
    values[row + x] = first
    values[one + x] = second
    values[two + x] = third
    values[three + x] = before - alpha * (Number(values[four + x]) + third)
  }
}

const isZero = (values: Float32Array, start: number, end: number): boolean => {
  while (start < end && values[start] === 0) start += 1
  return start === end
}

const liftRow = (
  values: Float32Array,
  row: number,
  above: number,
  below: number,
  width: number,
  factor: number,
): void => {
  for (let x = 0; x < width; x += 1)
    values[row + x] =
      Number(values[row + x]) - factor * (Number(values[above + x]) + Number(values[below + x]))
}

const liftWholeRow = (
  values: Float32Array,
  row: number,
  above: number,
  below: number,
  width: number,
  low: boolean,
): void => {
  if (low)
    for (let x = 0; x < width; x += 1)
      values[row + x] =
        Number(values[row + x]) - ((Number(values[above + x]) + Number(values[below + x]) + 2) >> 2)
  else
    for (let x = 0; x < width; x += 1)
      values[row + x] =
        Number(values[row + x]) + ((Number(values[above + x]) + Number(values[below + x])) >> 1)
}

/**
 * Add the next resolution level to the picture so far. The columns are lifted row by row, a few rows
 * behind the rows themselves, so the work stays in the processor's cache. Rows of zeros stay as they
 * are. The color of a black and white scan has nothing else.
 */
const synthesizeLevel = (
  low: Jpeg2000ResolutionCoefficients,
  high: Jpeg2000ResolutionCoefficients,
  reversible: boolean,
): Jpeg2000ResolutionCoefficients => {
  const { width, height, values } = high
  if (values.length !== width * height) throw invalidInput('JPEG 2000 wavelet level is invalid')
  const lowX = high.x0 & 1
  const lowY = high.y0 & 1
  const steps = height === 1 ? 0 : reversible ? 2 : 4
  const filled = new Uint8Array(height)
  const line = new Float32Array(width + 2 * padding)
  for (let next = 0; next < height + steps; next += 1) {
    if (next < height) {
      const start = next * width
      const end = start + width
      const lowRow = (next - lowY) >> 1
      const isLow = (next & 1) === lowY && lowRow < low.height
      const source = isLow ? lowRow * low.width : start + lowX
      const lows = isLow ? low.values : values
      if (!isZero(values, start, end) || (isLow && !isZero(lows, source, source + low.width))) {
        filled[next] = 1
        if (reversible || width === 1) {
          if (isLow)
            for (let x = 0; x < low.width; x += 1)
              values[start + lowX + 2 * x] = Number(lows[source + x])
          if (width > 1) {
            liftWholeSamples(values, start, end, lowX, true)
            liftWholeSamples(values, start, end, lowX ^ 1, false)
          } else if (lowX) values[start] = Number(values[start]) * 0.5
          line.set(values.subarray(start, end), padding)
        } else synthesizeRow(lows, source, isLow ? 1 : 2, values, start, width, lowX, line)
        // The columns start with the same factors as the rows.
        if (height === 1)
          for (let x = 0; x < width; x += 1)
            values[x] = lowY ? Number(line[padding + x]) * 0.5 : Number(line[padding + x])
        else if (reversible) values.set(line.subarray(padding, padding + width), start)
        else if ((next & 1) === lowY)
          for (let x = 0; x < width; x += 1) values[start + x] = Number(line[padding + x]) * scale
        else
          for (let x = 0; x < width; x += 1) values[start + x] = Number(line[padding + x]) / scale
      }
    }
    // Step s reaches row y after step s - 1 has reached the rows on both sides. All the steps of a
    // turn start from a low row.
    const last = next - 1
    if ((last & 1) !== lowY) continue
    if (steps === 4 && last >= 4 && next < height) {
      let used = 0
      for (let y = last - 4; y <= next; y += 1) used |= Number(filled[y])
      if (used) {
        liftFourRows(values, last * width, width)
        filled.fill(1, last - 3, next)
      }
      continue
    }
    for (let step = 0; step < steps; step += 1) {
      const y = last - step
      if (y < 0 || y >= height) continue
      const above = y ? y - 1 : 1
      const below = y + 1 < height ? y + 1 : y - 1
      if (!filled[above] && !filled[below]) continue
      filled[y] = 1
      if (reversible)
        liftWholeRow(values, y * width, above * width, below * width, width, step === 0)
      else liftRow(values, y * width, above * width, below * width, width, lifts[step] ?? 0)
    }
  }
  return high
}

export const inverseJpeg2000Wavelet = (
  levels: readonly Jpeg2000ResolutionCoefficients[],
  reversible: boolean,
): Jpeg2000ResolutionCoefficients => {
  const first = levels[0]
  if (!first) throw invalidInput('JPEG 2000 wavelet has no resolution levels')
  let result = first
  for (let index = 1; index < levels.length; index += 1) {
    const next = levels[index]
    if (!next) throw invalidInput('JPEG 2000 wavelet level is missing')
    result = synthesizeLevel(result, next, reversible)
  }
  return result
}
