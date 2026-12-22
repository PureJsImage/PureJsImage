import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { npy } from './support/blocks-run.ts'

const samples = [0, 128, 255, 10, 20, 30, 51, 102, 204, 7, 250, 99, 1, 2, 3, 200, 100, 50]
const picture = Uint8Array.from([...new TextEncoder().encode('P6\n2 3\n255\n'), ...samples])
const scaled = {
  scale: 1 / 255,
  mean: [0.485, 0.456, 0.406],
  std: [0.229, 0.224, 0.225],
}
// NumPy: ((a * (1 / 255) - mean) / std).astype(np.float32).transpose(2, 0, 1)
const chw = [
  [-2.1179039478302, -1.946656346321106, -1.2445415258407593],
  [-1.998030662536621, -2.1007792949676514, 1.307046890258789],
  [0.20518207550048828, -1.6855741739273071, -0.25],
  [2.341036319732666, -2.0007002353668213, -0.28501400351524353],
  [2.640000104904175, -1.2815686464309692, 1.7511111497879028],
  [-0.07895424962043762, -1.7521568536758423, -0.9329847693443298],
].flat()
const floats = (...values: readonly number[]) =>
  openImage(npy(values.length, Float32Array.from(values)), { axes: ['axis1', 'axis0'] })

describe('pixels for a model', () => {
  it('gives the numbers of NumPy in every order', async () => {
    const image = openImage(picture)
    const [planes, batch, rows] = await Promise.all([
      image.pixels({ type: 'float32', layout: 'chw', ...scaled }),
      image.pixels({ type: 'float32', layout: 'nchw', ...scaled }),
      image.pixels({ type: 'float32', ...scaled }),
    ])
    expect(planes).toMatchObject({ shape: [3, 3, 2], layout: 'chw', type: 'float32', missing: 0 })
    expect([...planes.data]).toEqual(chw)
    expect(planes.report).toContain('/ std, from -2.1179 to 2.64.')
    expect([batch.shape, [...batch.data]]).toEqual([[1, 3, 3, 2], chw])
    const turned = samples.map((_, i) => chw[6 * (i % 3) + Math.floor(i / 3)])
    expect([rows.shape, [...rows.data]]).toEqual([[3, 2, 3], turned])
  })

  it('rounds to the nearest byte and says what did not fit', async () => {
    const options = { type: 'uint8', layout: 'nhwc', scale: 1.5, mean: 10, std: [1, 2, 3] } as const
    const { data, shape, changes } = await openImage(picture).pixels(options)
    // NumPy: np.clip(np.rint((a * 1.5 - 10) / [1, 2, 3]), 0, 255)
    const numpy = [0, 91, 124, 5, 10, 12, 66, 72, 99, 0, 182, 46, 0, 0, 0, 255, 70, 22]
    expect([shape, data]).toEqual([[1, 3, 2, 3], Uint8Array.from(numpy)])
    expect(changes.map(({ code }) => code)).toEqual(['VALUES_SCALED', 'VALUES_CLIPPED'])
    expect(changes[1]?.message).toMatch(/^27\.8% of the numbers do not fit in 0 to 255/u)
    const fraction = await floats(0.1, 0.4).pixels({ type: 'uint8' })
    expect(fraction.report).toContain('Every number is 0. The samples are 0.1 to 0.4. Set "scale"')
  })

  it('counts missing samples and can fill them', async () => {
    const image = floats(1, Number.NaN, 2.5, 3.5)
    const float = await image.pixels({ type: 'float32' })
    expect([float.data, float.missing]).toEqual([Float32Array.of(1, Number.NaN, 2.5, 3.5), 1])
    expect(float.report).toContain('1 of 4 samples are missing. They are NaN. Set "missing"')
    const filled = await image.pixels({ type: 'float32', missing: -1, scale: 2 })
    expect(filled.data).toEqual(Float32Array.of(2, -1, 5, 7))
    // Halves go to the even number.
    const bytes = await image.pixels({ type: 'uint8' })
    expect(bytes.data).toEqual(Uint8Array.of(1, 0, 2, 4))
    expect(bytes.report).toContain('They are 0 here.')
  })

  it('puts transparent colors on a background', async () => {
    const header = 'P7\nWIDTH 2\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n'
    const colors = [10, 20, 30, 255, 100, 50, 0, 51]
    const data = Uint8Array.from([...new TextEncoder().encode(header), ...colors])
    const made = await openImage(data).pixels({ type: 'float32' })
    expect(made.data).toEqual(Float32Array.of(10, 20, 30, 224, 214, 204))
    expect(made.changes).toMatchObject([{ code: 'ALPHA_FLATTENED' }])
  })

  it('says what is wrong with an option', async () => {
    const image = openImage(picture)
    const wrong = async (options: object, message: string) =>
      expect(image.pixels(Object.assign({ type: 'float32' as const }, options))).rejects.toThrow(
        message,
      )
    await wrong({ mean: [1, 2] }, 'Set "mean" to one number, or to 3 numbers, for red, green, blue')
    await wrong({ std: 0 }, 'Set "std" to a finite number other than 0')
    await wrong({ layout: 'CHW' }, 'Set "layout" to one of hwc, chw, nhwc, nchw.')
    await wrong({ type: 'float16' }, 'Set "type" to one of float32, uint8.')
    await wrong({ normalize: true }, 'Unknown option "normalize"')
    await wrong({ type: undefined, scale: 2 }, '"scale" needs a type')
  })
})
