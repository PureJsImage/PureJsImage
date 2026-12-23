import { Finding } from '../shared/findings.ts'
import { Page, page } from '../shared/page.ts'
import { Warp, warp } from '../shared/page-warp.ts'
import { type Connect, derived, given, stepKey } from '../step.ts'

const radians = Math.PI / 180
const limit = 60000

// At the right slope, the tops of many letters land on the same few rows.
// Spread each vote over two bins so small changes in slope move the score smoothly.
function angle({ width, height, data }: Page) {
  const xs = new Uint16Array(limit),
    ys = new Uint16Array(limit)
  const rim = Math.max(1, Math.floor(Math.min(width, height) * 0.035))
  let n = 0
  for (let y = rim; y < height - rim; y++) {
    for (let x = rim; x < width - rim; x++) {
      const i = y * width + x
      if ((data[i - width] ?? 0) - (data[i] ?? 0) < 32) continue
      if (n === limit) return
      xs[n] = x
      ys[n++] = y
    }
  }
  if (n < Math.max(32, width / 3)) return
  const rows = new Float64Array(height + width + 8)
  function score(degrees: number, omitStrongest = false) {
    rows.fill(0)
    const slope = Math.tan(degrees * radians)
    for (let i = 0; i < n; i++) {
      const at = (ys[i] ?? 0) + width / 2 + 2 - slope * (xs[i] ?? 0)
      const k = Math.floor(at)
      rows[k] = (rows[k] ?? 0) + 1 - (at - k)
      rows[k + 1] = (rows[k + 1] ?? 0) + at - k
    }
    let sum = 0,
      strongest = 0
    for (let k = 1; k < rows.length - 1; k++) {
      const v = (rows[k - 1] ?? 0) + 2 * (rows[k] ?? 0) + (rows[k + 1] ?? 0)
      sum += v * v
      strongest = Math.max(strongest, v)
    }
    // Ignore the strongest edge when testing whether several lines agree.
    return omitStrongest ? sum - 1.5 * strongest * strongest : sum
  }
  let best = 0,
    peak = 0
  const scores = new Float64Array(129)
  for (let i = 0; i < scores.length; i++) {
    const degrees = i / 4 - 16
    const value = score(degrees)
    scores[i] = value
    if (value > peak) {
      best = degrees
      peak = value
    }
  }
  const coarse = best
  for (let j = -9; j <= 9; j++) {
    const degrees = coarse + j / 40
    const value = score(degrees)
    if (value > peak) {
      best = degrees
      peak = value
    }
  }
  if (Math.abs(best) > 15.2) return
  let next = 0,
    runnerUp = 0
  for (let i = 0; i < scores.length; i++)
    if (Math.abs(i / 4 - 16 - best) > Math.max(1.5, 390 / width)) {
      if ((scores[i] ?? 0) > next) {
        next = scores[i] ?? 0
        runnerUp = i / 4 - 16
      }
    }
  const confidence = 1 - score(runnerUp, true) / score(best, true)
  if (!next || !(confidence >= 0.14 && confidence <= 1)) return
  // Require more than a single strong edge, such as the top of a photo.
  let peaks = 0,
    last = -10
  for (let i = 1; i < rows.length - 1; i++) {
    const v = rows[i] ?? 0
    if (
      i - last >= 4 &&
      v > Math.max(6, width * 0.035, (1.8 * n) / height) &&
      v > (rows[i - 1] ?? 0) &&
      v >= (rows[i + 1] ?? 0)
    ) {
      peaks++
      last = i
    }
  }
  if (peaks < 2) return
  return { degrees: Math.max(-15, Math.min(15, best)), confidence }
}

export const connect: Connect = (input, values, context) => {
  const key = stepKey(input, context, values)
  const fit = derived(
    context,
    `${key}/angle`,
    [page(context, input)],
    ([v]) => {
      const result = angle(given(v, Page))
      if (!result)
        return new Warp(
          new Finding('No reliable angle. Confidence low', [
            {
              kind: 'angle',
              text: 'No clear lines within 15 degrees. Page unchanged. Use rotate if you know the angle.',
            },
          ]),
        )
      const { degrees, confidence } = result
      const finding = new Finding(
        `Lines at ${degrees} degrees clockwise. Confidence ${Math.round(confidence * 100)}%`,
        confidence < 0.25
          ? [
              {
                kind: 'angle',
                text: 'Several angles scored close together. Check the lines after straightening.',
              },
            ]
          : [],
      )
      if (!degrees) return new Warp(finding)
      const a = Math.cos(degrees * radians),
        c = Math.sin(degrees * radians)
      const x = input.image.width / 2,
        y = input.image.height / 2
      return new Warp(finding, { a, b: -c, c, d: a, tx: x - a * x + c * y, ty: y - c * x - a * y })
    },
    limit * 4 + 17000,
  )
  return warp(input, key, context, fit)
}
