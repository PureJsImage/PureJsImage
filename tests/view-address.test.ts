import { expect, it } from 'vitest'
import { inspect, openView } from '../src/index.ts'

const file = 'tests/fixtures/dng/sensor.dng'

it('uses the sensor when a DNG address selects a component', async () => {
  const view = await openView({ file, component: 0 }, { maxEdge: 64 })
  try {
    expect(view.overview.range?.black).toBeGreaterThanOrEqual(1024)
  } finally {
    await view.close()
  }
  await expect(openView({ file, component: 1 })).rejects.toThrow(/component/iu)
})

it('keeps the sensor in the suggested command even for one dataset', async () => {
  const { next } = await inspect({ file, dataset: 0 })
  expect(next).toEqual(['preview', 'INPUT', '--dataset', '0', '--output', 'preview.png'])
})
