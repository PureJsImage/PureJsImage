import { invalidInput } from '../../errors.ts'
import type { MeasurementResult } from './session.ts'

/** The last product is the ratio or NDVI. Each valid position has the same weight. */
export function measurementAnswer({ job, values, mask }: MeasurementResult, example: boolean) {
  const { request, selection } = job
  const { roi } = request
  const product = selection.outputs.at(-1)
  if (!product) throw invalidInput('Measurement has no result.')
  const rowCount = roi.width * roi.height
  const start = values.length - rowCount
  let sum = 0
  let correction = 0
  let valid = 0
  const rows = []
  for (let i = 0; i < rowCount; i++) {
    const value = mask[start + i] ? values[start + i] : null
    if (value !== null && value !== undefined) {
      const next = sum + value
      correction += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum
      sum = next
      valid++
    }
    if (i < 10)
      rows.push({
        x: roi.x + (i % roi.width),
        y: roi.y + Math.floor(i / roi.width),
        [product.name]: value,
      })
  }
  const warnings = [...job.warnings]
  if (example)
    warnings.unshift(
      'Example only. Replace both peaks and both backgrounds and remove --example before reporting a ratio.',
    )
  if (!valid)
    warnings.unshift(
      'No valid positions. Check missing samples, the denominator and the selected region.',
    )
  return {
    schemaVersion: 1,
    ...(example ? { example: true } : {}),
    answer: {
      product: product.name,
      mean: valid ? (sum + correction) / valid : null,
      unit: product.unit,
      valid,
      invalid: rowCount - valid,
    },
    request,
    rowCount,
    rows,
    ...(rowCount > rows.length
      ? { more: 'These are the first 10 positions. Use plan and run --plan to save all values.' }
      : {}),
    warnings,
  }
}
