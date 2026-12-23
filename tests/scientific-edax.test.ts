import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { examplePair } from '../examples/registered-measurements/sample.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createEdaxReader, edaxReader } from '../src/scientific/readers/edax.ts'
import { MemorySource } from '../src/source.ts'
import { hashImageSource } from '../src/source-identity.ts'

const { spd, spc, ipr } = examplePair()
const resource = (name: string, bytes: Uint8Array) => ({
  id: name,
  name,
  source: new MemorySource(bytes),
})
const primary = resource('map.spd', spd)
const spectrum = { name: 'map.spc' },
  imageParameters = { name: 'field.ipr' }
const companions = {
  async resolve(r: { readonly kind: string; readonly relativeName?: string }) {
    return r.relativeName === 'field.ipr' ? resource('field.ipr', ipr) : resource('map.spc', spc)
  },
}
it('detects the SPD signature and cross-checks independent SPC, IPR and count-only access', async () => {
  expect(readFileSync('tests/fixtures/scientific-containers/map.spd').equals(spd)).toBe(true)
  const registry = new ScientificReaderRegistry([edaxReader])
  expect((await registry.detect({ primary })).reader.id).toBe('purejsimage/edax')
  expect((await registry.detect({ primary: resource('map.spc', spc) })).reader.id).toBe(
    'purejsimage/edax',
  )
  await expect(
    registry.detect({ primary: resource('bad.spd', new Uint8Array(1068)) }),
  ).rejects.toThrow()
  for (const options of [{}, { spectrum }, { imageParameters }, { spectrum, imageParameters }]) {
    const doc = await createEdaxReader(options).open({ primary, companions })
    const map = await doc.openDataset('map')
    expect(map.descriptor.axes.map((a) => a.unit)).toEqual([
      'spectrum' in options ? 'keV' : undefined,
      ...('imageParameters' in options ? ['µm', 'µm'] : [undefined, undefined]),
    ])
    if (!map.readSeries) throw new Error('Missing spatial spectrum')
    const samples: number[] = []
    for await (const b of map.readSeries({
      axisId: 'energy',
      fixedIndices: [
        { axisId: 'x', index: 3 },
        { axisId: 'y', index: 1 },
      ],
    }))
      samples.push(...b.data)
    expect(samples).toEqual([0, 131, 0, 9])
    for await (const block of map.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'energy', index: 0 }],
      x: 2,
      y: 1,
      width: 2,
      height: 1,
    })) {
      expect([...block.data]).toEqual([0, 121, 0, 131])
    }
  }
  const standalone = await edaxReader.open({ primary: resource('single.spc', spc) })
  expect(standalone.datasets.map((s) => s.id)).toEqual(['spectrum'])
  const stored = await standalone.openDataset('spectrum')
  if (!stored.readSeries) throw new Error('Missing standalone spectrum')
  const samples: number[] = []
  for await (const block of stored.readSeries({
    axisId: 'energy',
    fixedIndices: [],
  }))
    samples.push(...block.data)
  expect(samples).toEqual([0, 0, 13, 92, 0, 0, 0, 210])
})
it('preserves the exact hashes of selected sidecars in each dependent dataset identity', async () => {
  const doc = await createEdaxReader({ spectrum, imageParameters }).open({ primary, companions })
  const iprResource = {
    id: imageParameters.name,
    identity: await hashImageSource(new MemorySource(ipr)),
  }
  const spcResource = { id: spectrum.name, identity: await hashImageSource(new MemorySource(spc)) }
  expect(doc.datasets.map(({ identity }) => identity.resources)).toEqual([
    [iprResource, spcResource, expect.objectContaining({ id: primary.id })],
    [spcResource],
  ])
})
it('rejects replacements and incompatible calibration independently of the valid raw grid', async () => {
  const identity = await hashImageSource(new MemorySource(ipr))
  const pinned = { ...imageParameters, sha256: identity.digest }
  await createEdaxReader({ imageParameters: pinned }).open({ primary, companions })
  await expect(createEdaxReader({ spectrum }).open({ primary })).rejects.toThrow(/Missing selected/)
  for (const option of [
    { spectrum: { ...spectrum, sha256: '0'.repeat(64) } },
    { imageParameters: { ...pinned, sha256: '0'.repeat(64) } },
  ]) {
    await expect(createEdaxReader(option).open({ primary, companions })).rejects.toThrow(
      /identity mismatch/,
    )
  }
  await expect(
    createEdaxReader({ imageParameters: { name: 'wrong.ipr' } }).open({ primary, companions }),
  ).rejects.toThrow(/Wrong EDAX/)
  await expect(
    createEdaxReader({ spectrum: { name: 'A/map.spc' } }).open({
      primary,
      companions: {
        async resolve() {
          return resource('B/map.spc', spc)
        },
      },
    }),
  ).rejects.toThrow(/Wrong EDAX/)
  await expect(
    edaxReader.open({ primary: resource('bad.spd', spd.subarray(0, 1070)) }),
  ).rejects.toThrow(/cut off/)
  const other = spd.slice()
  other[36] = 4
  await expect(edaxReader.open({ primary: resource('bad.spd', other) })).rejects.toThrow(/uint16/)
})

it('preserves uint8 counts and uses an explicit digest to resolve a documented IPR rename', async () => {
  const small = spd.slice(0, 1068 + 40)
  small[36] = 1
  for (let i = 0; i < 40; i++) small[1068 + i] = 255 - i
  const raw = resource('renamed.spd', small)
  const digest = await hashImageSource(new MemorySource(ipr))
  const context = {
    primary: raw,
    companions: {
      async resolve() {
        return resource('renamed.ipr', ipr)
      },
    },
  }
  const name = 'renamed.ipr'
  await expect(createEdaxReader({ imageParameters: { name } }).open(context)).rejects.toThrow(
    /SHA-256/,
  )
  const doc = await createEdaxReader({ imageParameters: { name, sha256: digest.digest } }).open(
    context,
  )
  const map = await doc.openDataset('map')
  expect(map.descriptor.sampleType).toBe('uint8')
  const values = []
  for await (const block of map.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'energy', index: 1 }],
    x: 1,
    y: 2,
    width: 3,
    height: 1,
  }))
    values.push(...block.data)
  expect(values).toEqual([232, 230, 228])
})
