import { describe, expect, it } from 'vitest'
import { fixture, table } from './helpers/second-image.ts'

describe('objects with measure', () => {
  it('gives no number for an object without samples', async () => {
    const data = await fixture('holes.tif')
    const low = { mask: { with: { steps: [{ threshold: { below: 452 } }] } } }
    const steps = [{ threshold: { above: 450.03 } }, { objects: { measure: { steps: [low] } } }]
    const { rows, columns } = await table({ data, steps })
    expect(columns.slice(-3).map(({ name }) => name)).toEqual(['mean', 'minimum', 'maximum'])
    const empty = rows.filter(({ mean }) => Number.isNaN(mean))
    expect(empty.length).toBeGreaterThan(0)
    expect(empty.length).toBeLessThan(rows.length)
    expect(empty.every((row) => Number.isNaN(row.minimum) && Number.isNaN(row.maximum))).toBe(true)
    for (const { mean = 0, minimum = 0, maximum = 0 } of rows)
      if (!Number.isNaN(mean))
        expect(450 < minimum && minimum <= mean && mean <= maximum).toBe(true)
  })

  it('measures colors as gray and says so', async () => {
    const data = await fixture('page-after.png')
    const steps = [{ gray: {} }, { threshold: { above: 200 } }, { objects: { measure: 'source' } }]
    const { report, rows } = await table({ data, steps })
    expect(report).toContain('CHECK Step 3 (objects) measured the colors of "measure" as gray.')
    expect(rows.every(({ minimum = 0 }) => minimum > 200)).toBe(true)
  })
})
