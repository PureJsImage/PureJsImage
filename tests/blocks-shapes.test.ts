import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { npy, pixels } from './support/blocks-run.ts'

const problem = (...steps: readonly unknown[]) => {
  try {
    checkProgram(steps)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return ''
}

describe('threshold', () => {
  const row = (values: readonly number[]) => npy(values.length, Float32Array.from(values))
  const marked = async (values: readonly number[], threshold: object) => {
    const { data, steps } = await pixels(row(values), [{ threshold }])
    return { marks: Array.from(data, Number).join(''), used: steps[0]?.threshold }
  }

  it('marks what lies between two numbers, without the numbers', async () => {
    const values = [1, 2, 3, 4, 5, Number.NaN]
    expect((await marked(values, { above: 1, below: 5 })).marks).toBe('011100')
    await expect(marked(values, { above: 5, below: 1 })).rejects.toThrow(/no value lies between/u)
    // The rule and the number can go together. The median is 3.
    const { marks, used } = await marked(values, { above: { deviations: 0 }, below: 5 })
    expect([marks, used]).toEqual(['000100', { above: 3, below: 5 }])
  })

  it('counts noise deviations from the median, on both sides', async () => {
    // scipy.stats.median_abs_deviation(values, scale='normal') is 1.482602218505602.
    const values = [7, 8, 9, 10, 11, 12, 13, 90, -70]
    const { used } = await marked(values, { above: { deviations: 3 } })
    const level = 10 + 3 * 2 * 1.482602218505602
    expect(used).toEqual({ above: expect.closeTo(level, 3) })
    const below = await marked(values, { below: { deviations: 3 } })
    expect(below.marks).toBe('000000001')
    // Most samples are equal, so the median distance is zero. The mean distance is 20.
    const flat = [0, 0, 0, 0, 100]
    const { used: found } = await marked(flat, { above: { deviations: 2 } })
    expect(found).toEqual({ above: expect.closeTo(2 * 20 * Math.sqrt(Math.PI / 2), 3) })
    // Nothing is present.
    expect((await marked([Number.NaN], { above: { deviations: 2 } })).marks).toBe('0')
  })

  it('finds the noise although one sample is a million times larger', async () => {
    const values = Array.from({ length: 1000 }, (_, i) => Math.sin(i * i) * 1e-3)
    const deviations = 2.5
    const { used } = await marked([...values, 5000], { above: { deviations } })
    const sorted = [...values, 5000].sort((a, b) => a - b)
    const median = sorted[500] ?? 0
    const spread = sorted.map((value) => Math.abs(value - median)).sort((a, b) => a - b)[500] ?? 0
    const level = median + deviations * 1.482602218505602 * spread
    expect(used).toEqual({ above: expect.closeTo(level, 4) })
  })

  it('explains its rules when a program asks for auto', () => {
    const text = problem({ threshold: { above: 'auto' } })
    expect(text).toMatch(/no rule suits every image/u)
    expect(
      text.split('\n').filter((line) => /^('otsu'|'li'|\{ deviations)/u.test(line)),
    ).toHaveLength(3)
    expect(problem({ threshold: { above: 'mean' } })).toContain(
      "a number, 'otsu', 'li' or { deviations: 3 }",
    )
    expect(problem({ threshold: { above: { deviations: -1 } } })).toContain('{ deviations: 3 }')
  })
})
