import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { parseMeasurementRequest } from '../src/analysis/measurements/index.ts'
import { openMeasurementFile } from '../src/analysis/measurements/node.ts'

it('plans one nearest channel per peak and replays exact centers', async () => {
  const file = 'tests/fixtures/scientific-containers/raman.wdf'
  const request = parseMeasurementRequest(
    JSON.parse(await readFile('examples/verified-measurements/raman.json', 'utf8')),
  )
  if (request.operation !== 'peak-ratio') throw new Error('Expected Raman request')
  const session = await openMeasurementFile('wdf', file)
  try {
    const plan = await session.plan({
      ...request,
      peakA: { nearest: 524 },
      peakB: { nearest: 605 },
    })
    expect(plan.request).toEqual({ ...request, peakA: { from: 525, to: 525 } })
    expect((await session.run(plan)).values.slice(-4)).toEqual(new Float64Array(4).fill(1))
    await expect(session.plan({ ...request, peakA: { nearest: 550 } })).rejects.toThrow(
      'equally close',
    )
    await expect(session.plan({ ...request, peakB: { nearest: 615 } })).rejects.toThrow(
      'outside 500 to 610',
    )
    await expect(
      session.plan({ ...request, peakA: { ...request.peakA, nearest: 525 } }),
    ).rejects.toThrow('Unknown property')
  } finally {
    await session.close()
  }
})
