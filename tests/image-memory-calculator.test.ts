import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  estimateBuffers,
  formatMiB,
  maxDimension,
  maxJobs,
  photo,
  resizeAdvice,
} from '../docs-astro/src/utils/image-memory-calculator.ts'
import { convert, explainConvert } from '../src/convert/index.ts'

describe('PNG resize advice', () => {
  const options = { maxManagedBytes: 8 * 1024 * 1024 }
  const picture = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: 'red' } })

  async function advice(input: Uint8Array, width: number) {
    const { managedMemory, reads } = await explainConvert(input, { format: 'png', width }, options)
    if (managedMemory?.status !== 'unknown') throw Error('Expected an unknown bound')
    return resizeAdvice(managedMemory.reason, reads.region.width)
  }

  it('keeps the only row when reducing the width', async () => {
    const row = await picture(100, 1).png().toBuffer()
    expect(await advice(row, 100)).toContain('below 100 px')
    await expect(convert(row, { format: 'png', width: 50 }, options)).resolves.toMatchObject({
      width: 50,
      height: 1,
    })
  })

  it('asks for a wider source when there is only one column', async () => {
    const column = await picture(1, 100).png().toBuffer()
    expect(await advice(column, 1)).toContain('wider than the target')
    const wider = await picture(2, 100).png().toBuffer()
    await expect(convert(wider, { format: 'png', width: 1 }, options)).resolves.toMatchObject({
      width: 1,
      height: 50,
    })
  })

  it('accepts a PNG saved upright at the same target width', async () => {
    const rotated = await picture(100, 60)
      .withMetadata({ orientation: 6 })
      .withIccProfile('srgb', { attach: false })
      .png()
      .toBuffer()
    const result = await convert(rotated, { format: 'png', width: 2 }, options)
    expect(result).toMatchObject({ width: 2, height: 3 })
    expect(result.bytes).toEqual((await convert(rotated, { format: 'png', width: 2 })).bytes)
    const upright = await sharp(rotated).autoOrient().png().toBuffer()
    await expect(convert(upright, { format: 'png', width: 2 }, options)).resolves.toMatchObject({
      width: 2,
      height: 3,
    })
  })
})

describe('image memory calculator', () => {
  it('adds simultaneous full-size and resized RGBA buffers and counts whole jobs', () => {
    expect(estimateBuffers(photo)).toEqual({
      source: 48_000_000,
      output: 4_320_000,
      copy: 0,
      perJob: 52_320_000,
      total: 209_280_000,
      budget: 268_435_456,
      bytesPerPixel: 4,
      capacity: 5,
    })
    expect(formatMiB(48_000_000)).toBe('45.78 MiB')
    expect(formatMiB(1)).toBe('<0.01 MiB')
  })

  it('counts the extra source copy once per job and uses bytes for the exact budget boundary', () => {
    const settings = {
      ...photo,
      sourceWidth: 256,
      sourceHeight: 256,
      outputWidth: 512,
      outputHeight: 256,
      extraCopy: true,
      channels: 2,
      depth: 16,
      jobs: 1,
      budgetMiB: 1,
    }
    expect(estimateBuffers(settings)).toMatchObject({
      source: 262_144,
      copy: 262_144,
      output: 524_288,
      total: 1_048_576,
      capacity: 1,
    })
    expect(estimateBuffers({ ...settings, outputWidth: 513 }).capacity).toBe(0)
  })

  it('keeps byte counts exact at the largest supported size without allocating pixels', () => {
    const { total } = estimateBuffers({
      ...photo,
      sourceWidth: maxDimension,
      sourceHeight: maxDimension,
      outputWidth: maxDimension,
      outputHeight: maxDimension,
      jobs: maxJobs,
      extraCopy: true,
      depth: 32,
    })
    expect(Number.isSafeInteger(total)).toBe(true)
    expect(total).toBe(6_144_000_000_000_000)
  })

  it.each([
    { sourceWidth: 0 },
    { sourceHeight: -1 },
    { outputWidth: Number.NaN },
    { outputHeight: maxDimension + 1 },
    { channels: 5 },
    { depth: 12 },
    { jobs: 1.5 },
    { jobs: maxJobs + 1 },
    { budgetMiB: Infinity },
  ])('rejects invalid settings %j', (change) => {
    expect(() => estimateBuffers({ ...photo, ...change })).toThrow(RangeError)
  })
})
