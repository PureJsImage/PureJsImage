import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { ScientificDocument } from '../src/scientific/reader.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createMlaXpointsReader, mlaXpointsReader } from '../src/scientific/readers/mla-xpoints.ts'
import { MemorySource } from '../src/source.ts'
import { hashImageSource } from '../src/source-identity.ts'
import { mlaExample } from './helpers/mla.ts'

function pair() {
  const { xpoints, jkf } = mlaExample()
  const primary = { id: 'source', name: 'test.xpoints', source: new MemorySource(xpoints) }
  const context = {
    primary,
    companions: {
      async resolve() {
        return { id: 'link', name: 'test.jkf', source: new MemorySource(jkf) }
      },
    },
  }
  return { context, xpoints, jkf }
}
const options = { jkf: { name: 'test.jkf' } }
async function row(doc: ScientificDocument, id: 'points' | 'spectra', index: number) {
  const ds = await doc.openDataset(id)
  if (!ds.readSeries) throw new Error('Missing record reader')
  const values: number[] = []
  for await (const block of ds.readSeries({
    axisId: id === 'points' ? 'field' : 'energy',
    fixedIndices: [{ axisId: 'record', index }],
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
    for (let i = 0; i < block.length; i++)
      values.push(id === 'points' ? view.getFloat64(i * 8) : view.getUint32(i * 4))
  }
  return values
}

it('keeps repeated points and uses offset joins with explicit missing bins', async () => {
  const { context, xpoints } = pair()
  expect(readFileSync('tests/fixtures/scientific-containers/points.xpoints').equals(xpoints)).toBe(
    true,
  )
  const registry = new ScientificReaderRegistry([mlaXpointsReader])
  expect((await registry.detect(context)).reader.id).toBe('purejsimage/mla-xpoints')
  const raw = await mlaXpointsReader.open(context)
  expect(await row(raw, 'points', 1)).toEqual([3, 2, 1, 1, 0, 0, 2, 83, 84])
  const selected = await createMlaXpointsReader(options).open(context)
  expect(await row(selected, 'spectra', 1)).toEqual([256, 65535, 65536])
  expect(await row(selected, 'spectra', 0)).toEqual([9, 17, 224])
  expect(await row(selected, 'points', 1)).toEqual([3, 2, 1, 1, 0, 0, 2, 83, 84, 71, 9, 27])
  expect(await row(selected, 'points', 0)).toEqual([3, 2, 1, 1, 0, 0, 3, 0, 83, 71, 9, 27])
  const spectra = await selected.openDataset('spectra')
  expect(spectra.descriptor.noDataValue).toBe(65536)
  expect(spectra.descriptor.axes[0]?.coordinates.type).toBe('index')
  const blocks = []
  for await (const b of spectra.readPlane({
    displayAxes: ['energy', 'record'],
    fixedIndices: [],
    x: 1,
    y: 0,
    width: 1,
    height: 2,
  }))
    blocks.push(...b.data)
  expect(blocks).toEqual([0, 0, 0, 17, 0, 0, 255, 255])
  await selected.close?.()
  await expect(row(selected, 'points', 0)).rejects.toThrow(/Closed/)
  expect((await row(raw, 'spectra', 1))[1]).toBe(65535)
})
it('bounds indexing and rejects changed bytes on record reads and pinned reopens', async () => {
  const { context, xpoints } = pair()
  await expect(createMlaXpointsReader({ maxRecords: 1 }).open(context)).rejects.toThrow(
    /maxRecords/,
  )
  const reader = createMlaXpointsReader({
    ...options,
    sha256: 'bf83552ff2f21e0d4d1abfa2f134e19941a7fe5437acb549f4e16e556bf9f72b',
  })
  const doc = await reader.open(context)
  xpoints[80] = 44
  await expect(row(doc, 'spectra', 0)).rejects.toThrow(/changed/)
  await expect(row(doc, 'points', 0)).rejects.toThrow(/Closed MLA index/)
  await expect(row(doc, 'spectra', 1)).rejects.toThrow(/Closed MLA index/)
  await expect(reader.open(context)).rejects.toThrow(/identity/)
  await expect(
    createMlaXpointsReader({ jkf: { ...options.jkf, sha256: '0'.repeat(64) } }).open(context),
  ).rejects.toThrow(/identity/)
  const controller = new AbortController()
  controller.abort()
  await expect(reader.open({ ...context, signal: controller.signal })).rejects.toThrow()
  await expect(
    mlaXpointsReader.open({
      primary: { id: 'short', source: new MemorySource(xpoints.subarray(0, 166)) },
    }),
  ).rejects.toThrow(/Truncated/)
})
it('keys spectra by indexed bytes and includes the JKF digest only on joined points', async () => {
  const { context, xpoints, jkf } = pair()
  const reader = createMlaXpointsReader(options)
  const doc = await reader.open(context)
  const original = { id: 'source', identity: await hashImageSource(context.primary.source) }
  const links = { id: 'link', identity: await hashImageSource(new MemorySource(jkf)) }
  expect(doc.datasets.map(({ identity }) => identity.resources)).toEqual([
    [original],
    [links, original],
  ])
  await doc.close?.()
  // Keep the original MemorySource object and size. Its session identity is unchanged.
  xpoints[80] = 44
  const replacement = await reader.open(context)
  const changed = { id: 'source', identity: await hashImageSource(context.primary.source) }
  expect(changed).not.toEqual(original)
  expect(replacement.datasets.map(({ identity }) => identity.resources)).toEqual([
    [changed],
    [links, changed],
  ])
  await replacement.close?.()
})
it('does not infer a valid measurement or a grain from a file name', async () => {
  const { context, xpoints } = pair()
  const reader = createMlaXpointsReader(options)
  await expect(reader.open({ primary: context.primary })).rejects.toThrow(/Missing/)
  await expect(
    createMlaXpointsReader({ jkf: { name: 'A/test.jkf' } }).open({
      primary: context.primary,
      companions: {
        async resolve() {
          return { ...(await context.companions.resolve()), name: 'B/test.jkf' }
        },
      },
    }),
  ).rejects.toThrow(/Missing selected JKF/)
  for (const i of [0, 16, 0x120 + 8, 0x120 + 1040 + 96 + 64 + 40, -128 - 2 + 20, -64 - 2 + 8]) {
    const sample = pair()
    const offset = i < 0 ? i + sample.jkf.length : i
    sample.jkf[offset] = 0
    await expect(reader.open(sample.context)).rejects.toThrow()
  }
  xpoints[0] = 0
  await expect(new ScientificReaderRegistry([reader]).detect(context)).rejects.toThrow()
})
