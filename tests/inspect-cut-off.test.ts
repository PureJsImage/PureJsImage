import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { inspect, preview } from '../src/inspect/index.ts'

const fixture = (name: string) =>
  readFileSync(`tests/fixtures/${name.endsWith('.svs') ? '' : 'scientific-containers/'}${name}`)

describe('files that are cut off', () => {
  // One file for each way that a format declares its length.
  it.each([
    ['aperio-cmu-1-small-region.svs', 0.98],
    ['lossless.nd2', 0.3],
    ['a.ome.tif', 0.98],
    ['weather.grib2', 0.3],
    ['simulation.emd', 0.98],
    ['numeric.npz', 0.3],
    ['image.bcf', 0.3],
    ['events.raw', 0.98],
    ['session.gwy', 0.3],
  ])('says that %s is cut off at %s', async (name, part) => {
    const bytes = fixture(name)
    const { code, message } = await inspect(bytes.subarray(0, bytes.length * part), { name })
    expect([code, message]).toEqual([
      'TRUNCATED_INPUT',
      'The file is cut off. It ends before the data that it declares. Copy it again.',
    ])
  })

  it('names the missing bytes when only the samples are cut off', async () => {
    const bytes = fixture('positions.ome.tif')
    const name = 'positions.ome.tif'
    const cut = bytes.subarray(0, bytes.length * 0.98)
    const { status, datasetCount } = await inspect(cut, { name })
    expect(status).toBe('open')
    await expect(
      preview(cut, { name, dataset: datasetCount - 1, at: { time: 0, channel: 0, z: 0 } }),
    ).rejects.toThrow(/The file is cut off\. Its data goes on to byte \d+/u)
  })

  it('blames the length, not the layout or the choice of a reader', async () => {
    const grid = new Uint8Array(40 + 4 * 6)
    const view = new DataView(grid.buffer)
    for (const [i, value] of [10, 20, 1, 1].entries()) view.setFloat64(i * 8, value)
    view.setInt32(32, 2)
    view.setInt32(36, 3)
    expect((await inspect(grid, { name: 'geoid.gtx' })).status).toBe('open')
    expect(await inspect(grid.subarray(0, -1), { name: 'geoid.gtx' })).toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
    const header = fixture('dynamics.PAR')
    const companions = [{ name: 'dynamics.REC', input: fixture('dynamics.REC') }]
    const cut = header.subarray(0, header.length * 0.7)
    expect(await inspect(cut, { name: 'dynamics.PAR', companions })).toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringMatching(
        /^The file is incomplete or inconsistent with the selected format\. Reason: .+\.$/u,
      ),
    })
  })
})
