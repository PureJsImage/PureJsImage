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

it('stops reading cached pictures when the caller cancels the view', async () => {
  const controller = new AbortController()
  const view = await openView(file, { maxEdge: 64, signal: controller.signal })
  try {
    const tiles = view.tiles()
    controller.abort(new Error('Stop reading'))
    await expect(view.zoom(view.overview.region)).rejects.toThrow('Stop reading')
    await expect(tiles[Symbol.asyncIterator]().next()).rejects.toThrow('Stop reading')
  } finally {
    await view.close()
  }
})

it('counts the tokens of the enlarged picture before making a small tile', async () => {
  const view = await openView(file, { maxEdge: 96 })
  try {
    const tiles = view.tiles()
    expect(tiles.count).toBe(1)
    for await (const tile of tiles) expect(tiles.tokens).toBe(tile.tokens)
  } finally {
    await view.close()
  }
})
