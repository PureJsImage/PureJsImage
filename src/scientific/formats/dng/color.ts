import {
  adaptedSrgbMatrix,
  multiplyMatrixVector as apply,
  inverse3x3,
  multiply3x3 as mul,
} from '../../../codecs/icc.ts'
import { invalidInput, unsupportedOperation } from '../../../errors.ts'
import { type Dng, numbers, one } from './header.ts'

const diagonal = (r: number, g: number, b: number) => Float64Array.of(r, 0, 0, 0, g, 0, 0, 0, b)
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1]
const kelvin: Record<number, number> = {
  1: 5500,
  3: 2856,
  4: 5500,
  9: 5500,
  10: 6500,
  11: 7500,
  17: 2856,
  18: 4874,
  19: 6774,
  20: 5503,
  21: 6504,
  22: 7504,
  23: 5003,
  24: 3200,
}
function mix(a: readonly number[], b: readonly number[], t: number) {
  if (a.length !== 9 || b.length !== 9) throw invalidInput('Expected a 3 by 3 DNG camera matrix.')
  return Float64Array.from(a, (v, i) => v + t * ((b[i] ?? 0) - v))
}

export async function camera(d: Dng, warnings: string[]) {
  const { root } = d
  const ev = (await one(root, 50730, 0)) + (await one(root, 51109, 0))
  if (Math.abs(ev) > 32) throw invalidInput('Invalid DNG baseline exposure.')
  const exposure = 2 ** ev
  if (d.channels === 1 && d.raw.photometric === 34892)
    return { matrix: diagonal(exposure, exposure, exposure), neutral: [1, 1, 1] }
  const cm1 = await numbers(root, 50721),
    cm2 = await numbers(root, 50722, cm1)
  const cc1 = await numbers(root, 50723, identity),
    cc2 = await numbers(root, 50724, cc1)
  const f1 = await numbers(root, 50964),
    f2 = await numbers(root, 50965, f1)
  const [ar = 1, ag = 1, ab = 1] = await numbers(root, 50727, [1, 1, 1], 3)
  const analog = diagonal(ar, ag, ab)
  const [r, g, b] = await numbers(root, 50728, [], 3)
  if (!r || !g || !b || Math.min(r, g, b) <= 0)
    throw unsupportedOperation(
      'DNG needs AsShotNeutral for white balance. Export a camera preview.',
    )
  const scale = Math.max(r, g, b)
  const neutral: [number, number, number] = [r / scale, g / scale, b / scale]
  if (!cm1.length) {
    if (d.channels === 1)
      throw unsupportedOperation('DNG mosaic needs ColorMatrix1. Export with a camera profile.')
    warnings.push('No color matrix. Assuming linear sRGB primaries.')
    return {
      matrix: diagonal(exposure / neutral[0], exposure / neutral[1], exposure / neutral[2]),
      neutral,
    }
  }
  const a = kelvin[await one(root, 50778, 0)],
    z = kelvin[await one(root, 50779, 0)]
  if (cm1 !== cm2 && (!a || !z || a === z))
    warnings.push('Unknown calibration illuminant. Used the first matrix.')
  // Solve for the illuminant of the recorded neutral. Interpolate in reciprocal kelvin.
  let t = 0
  for (let step = 0; step <= 12; step++) {
    const calibration = mul(analog, mix(cc1, cc2, t))
    const inverse = inverse3x3(mul(calibration, mix(cm1, cm2, t)))
    const [X, Y, Z] = apply(inverse, neutral)
    if (!(Y > 0)) throw invalidInput('Invalid DNG neutral or color matrix.')
    if (step < 12 && a && z && a !== z) {
      const total = X + Y + Z
      // McCamy's approximation to the correlated color temperature.
      const n = (X / total - 0.332) / (0.1858 - Y / total)
      const temp = 449 * n ** 3 + 3525 * n * n + 6823.3 * n + 5520.33
      const next = Math.min(1, Math.max(0, (1 / temp - 1 / a) / (1 / z - 1 / a)))
      if (Number.isFinite(next) && Math.abs(next - t) > 0.0001) {
        t = next
        continue
      }
    }
    if (f1.length) {
      const ref = inverse3x3(calibration)
      const [u, v, w] = apply(ref, neutral)
      if (Math.min(u, v, w) <= 0) throw invalidInput('Invalid DNG reference neutral.')
      const balanced = mul(diagonal(exposure / u, exposure / v, exposure / w), ref)
      return {
        neutral,
        matrix: adaptedSrgbMatrix(mul(mix(f1, f2, t), balanced), [0.96422, 1, 0.82521]),
      }
    }
    return {
      neutral,
      matrix: adaptedSrgbMatrix(
        inverse.map((v) => (v * exposure) / Y),
        [X / Y, 1, Z / Y],
      ),
    }
  }
  throw invalidInput('Invalid DNG illuminants.')
}
