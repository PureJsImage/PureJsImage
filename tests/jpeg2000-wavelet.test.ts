import { expect, it } from 'vitest'
import { inverseJpeg2000Wavelet } from '../src/codecs/jpeg2000-wavelet.ts'

/** The lifting steps as the standard writes them, one line at a time and one step after the other. */
function lift(line: Float32Array, odd: number, reversible: boolean) {
  const last = line.length - 1
  if (last === 0) return odd ? line.map((value) => value * 0.5) : line
  const at = (i: number) => line[i < 0 ? -i : i > last ? 2 * last - i : i] ?? 0
  const step = (parity: number, change: (value: number, sum: number) => number) => {
    for (let i = parity; i <= last; i += 2) line[i] = change(at(i), at(i - 1) + at(i + 1))
  }
  if (reversible) {
    step(odd, (value, sum) => value - ((sum + 2) >> 2))
    step(odd ^ 1, (value, sum) => value + (sum >> 1))
    return line
  }
  step(odd ^ 1, (value) => value / 1.230174104914001)
  step(odd, (value) => value * 1.230174104914001)
  step(odd, (value, sum) => value - 0.443506852043971 * sum)
  step(odd ^ 1, (value, sum) => value - 0.882911075530934 * sum)
  step(odd, (value, sum) => value + 0.052980118572961 * sum)
  step(odd ^ 1, (value, sum) => value + 1.586134342059924 * sum)
  return line
}

it('undoes the wavelet like the plain steps of the standard, bit for bit', () => {
  let state = 20261223
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
  for (let round = 0; round < 400; round++) {
    const reversible = round % 2 === 0
    const [x0, y0] = [Math.floor(random() * 4), Math.floor(random() * 4)]
    const [x1, y1] = [x0 + 1 + Math.floor(random() * 21), y0 + 1 + Math.floor(random() * 21)]
    const [width, height] = [x1 - x0, y1 - y0]
    const lowX = Math.ceil(x0 / 2),
      lowY = Math.ceil(y0 / 2)
    const low = { width: Math.ceil(x1 / 2) - lowX, height: Math.ceil(y1 / 2) - lowY }
    // Whole rows and planes of zeros are common in scans.
    const empty = random()
    const sample = () =>
      reversible ? Math.floor(random() * 200) - 100 : Math.fround(random() * 200 - 100)
    const lows = new Float32Array(low.width * low.height).map(() => (empty < 0.2 ? 0 : sample()))
    const blankRows = Array.from({ length: height }, () => random() < empty)
    const highs = new Float32Array(width * height)
    const all = new Float32Array(width * height)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const isLow = (x + x0) % 2 === 0 && (y + y0) % 2 === 0
        const i = y * width + x
        if (!isLow) highs[i] = blankRows[y] ? 0 : sample()
        all[i] = isLow
          ? (lows[(((y + y0) >> 1) - lowY) * low.width + ((x + x0) >> 1) - lowX] ?? 0)
          : (highs[i] ?? 0)
      }
    for (let y = 0; y < height; y++)
      all.set(lift(all.slice(y * width, (y + 1) * width), x0 % 2, reversible), y * width)
    for (let x = 0; x < width; x++) {
      const column = Float32Array.from({ length: height }, (_, y) => all[y * width + x] ?? 0)
      lift(column, y0 % 2, reversible).forEach((value, y) => {
        all[y * width + x] = value
      })
    }
    const result = inverseJpeg2000Wavelet(
      [
        { x0: lowX, y0: lowY, ...low, values: lows },
        { x0, y0, width, height, values: highs },
      ],
      reversible,
    )
    // Zero and minus zero are the same sample.
    expect(result.values.map((value) => value + 0)).toEqual(all.map((value) => value + 0))
  }
})
