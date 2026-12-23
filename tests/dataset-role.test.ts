import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { extract, inspect, preview, scan } from '../src/inspect/index.ts'
import { mainDatasetIndex } from '../src/scientific/reader.ts'

const fixture = (name: string) => readFileSync(`tests/fixtures/${name}`)
const containers = 'scientific-containers'

describe('the main picture of a file', () => {
  it.each([
    ['aperio-cmu-1-small-region.svs', ['main', 'thumbnail', 'label', 'overview']],
    [`${containers}/tiles.scn`, ['main', 'overview', 'overview']],
    [`${containers}/joints.bif`, ['main', 'overview', undefined]],
    [`${containers}/philips.tiff`, ['main', 'overview', 'label']],
  ])('is known and is the default in %s', async (path, roles) => {
    const { datasets, message, next } = await inspect(fixture(path), { name: path })
    expect(datasets.map(({ role }) => role)).toEqual(roles)
    expect(message).toBe(
      `This file has ${roles.length} datasets. "dataset" 0 is the main picture and the default.`,
    )
    expect(next).toEqual(expect.arrayContaining(['--dataset', '0']))
  })

  it('is read when no dataset is given, and the result says so', async () => {
    const input = fixture(`${containers}/philips.tiff`)
    const name = 'slide.tiff'
    const region = { x: 0, y: 0, width: 4, height: 2 }
    const picture = await preview(input, { name, region })
    expect(picture.selection).toMatchObject({ dataset: 0 })
    expect(picture.selection?.defaults).toContain('dataset')
    expect(picture.bytes).toEqual((await preview(input, { name, region, dataset: 0 })).bytes)
    expect((await extract(input, { name, region })).npy).toEqual(
      (await extract(input, { name, region, dataset: 0 })).npy,
    )
    const label = await inspect(input, { name, dataset: 2 })
    expect(label.datasets[0]).toMatchObject({ index: 2, role: 'label' })
    expect(label.message).not.toContain('main picture')
    const { entries } = await scan([{ name, input }])
    expect(entries[0]?.datasets.map(({ role }) => role)).toEqual(['main', 'overview', 'label'])
  })

  it('is a choice when a file holds several', async () => {
    const input = fixture(`${containers}/areas.scn`)
    const { datasets } = await inspect(input, { name: 'areas.scn' })
    expect(datasets.map(({ role }) => role)).toEqual(['main', 'main', 'overview'])
    await expect(preview(input, { name: 'areas.scn' })).rejects.toThrow('This file has 3 datasets')
    expect(mainDatasetIndex([{ id: 'a' }])).toBe(0)
    expect(mainDatasetIndex([{ id: 'a' }, { id: 'b' }])).toBeUndefined()
    expect(
      mainDatasetIndex([
        { id: 'a', role: 'thumbnail' },
        { id: 'b', role: 'main' },
      ]),
    ).toBe(1)
  })
})
