import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { wdfMap } from '../benchmark/scientific/wdf-map.ts'
import type { PlaceQuestion } from '../src/cite/node.ts'

const load = createRequire(import.meta.url)
const { cite, openCitation }: typeof import('../src/cite/node.ts') = load('../src/cite/node.ts')
const { collectFolder, checkFolder }: typeof import('../src/collect/node.ts') =
  load('../src/collect/node.ts')
const { command }: typeof import('../src/analysis/measurements/command.ts') = load(
  '../src/analysis/measurements/command.ts',
)
const point = (v: number) => ({ from: v, to: v })
const measure: PlaceQuestion = {
  schemaVersion: 1,
  operation: 'peak-ratio',
  datasetId: 'image',
  spectralAxis: 'shift',
  unit: 'cm⁻¹',
  roi: { x: 1, y: 0, width: 2, height: 2 },
  peakA: { from: 525, to: 575 },
  backgroundA: point(500),
  peakB: { nearest: 610 },
  backgroundB: point(575),
  above: 2,
  take: 1,
}
const file = 'tests/fixtures/scientific-containers/raman.wdf'

it('counts strict bounds, pages the matches and checks the actual sums and plot', async () => {
  const { places, citations } = await cite(file, { measure })
  expect(places).toMatchObject({
    answer: { visited: 4, matches: 4, invalid: 0, other: 0 },
    nextOffset: 1,
    rows: [{ x: 1, y: 0, sumA: 34, meanA: 2, netA: 30, sumB: 32, meanB: 22, netB: 10, ratio: 3 }],
    channels: { peakA: [1, 2], backgroundA: [0], peakB: [3], backgroundB: [2] },
    csv: 'shift (cm⁻¹),"1,0"\r\n500,2\r\n525,12\r\n575,22\r\n610,32\r\n',
  })
  // One place has details here, and the table has all of them.
  expect(places?.table?.split('\r\n')).toEqual([
    'column,row,stage x,stage y,stage unit,ratio,net A,net B,reason',
    expect.stringMatching(/^1,0,.*,3,30,10,$/u),
    expect.stringMatching(/^2,0,.*,3,30,10,$/u),
    expect.stringMatching(/^1,1,.*,3,30,10,$/u),
    expect.stringMatching(/^2,1,.*,3,30,10,$/u),
    '',
  ])
  expect(places?.pictures[0]?.tokens).toBeLessThan(1000)
  expect(Array.from(places?.pictures[0]?.bytes.slice(0, 4) ?? [])).toEqual([137, 80, 78, 71])
  const first = citations[0]
  if (!first?.spectrum || !first.value) throw Error('No citation')
  expect((await openCitation(JSON.stringify(first), { file })).same).toBe('yes')
  for (const patch of [
    { value: { ...first.value, value: 4 } },
    { spectrum: { ...first.spectrum, channels: { peakA: [2] } } },
    { spectrum: { ...first.spectrum, calculation: { ...places?.rows[0], netB: 7 } } },
    {
      spectrum: {
        ...first.spectrum,
        calculation: { ...places?.rows[0], stage: { x: 1, y: 1, unit: 'nm' } },
      },
    },
    { regions: [{ role: 'place', x: 2, y: 0, width: 1, height: 1 }] },
  ])
    expect((await openCitation(JSON.stringify({ ...first, ...patch }), { file })).same).not.toBe(
      'yes',
    )
  const next = await cite(file, { measure: { ...measure, offset: 2, spectra: false, below: 3.1 } })
  expect(next.places?.rows).toMatchObject([{ x: 1, y: 1 }])
  expect(next.places?.csv).toBeUndefined()
  const second = next.citations[0]
  if (!second) throw Error('Missing numeric citation')
  const reopened = await openCitation(second, { file })
  expect(reopened.same).toBe('yes')
  expect(reopened.picture).toBeUndefined()
  for (const edge of [{ above: 3 }, { below: 3 }])
    expect((await cite(file, { measure: { ...measure, ...edge } })).places?.answer.other).toBe(4)
  await expect(
    cite(file, { measure: { ...measure, peakA: { from: 499, to: 576 } } }),
  ).rejects.toThrow(/within/)
  await expect(cite(file, { measure: { ...measure, above: 4, below: 3 } })).rejects.toThrow(
    /smaller/,
  )
})

it('keeps invalid places separate on a descending axis with Y first and one selected column', async () => {
  const { bytes, shiftOffset, dataOffset } = wdfMap(2, 7, 4, 'y')
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < 4; i++) view.setFloat32(shiftOffset + i * 4, 503 - i, true)
  const samples = [
    [9, 1, 3, 1],
    [1, 2, 3, 1],
    [4, 2, 2, 2],
    [4, 2, -1, 2],
    [NaN, 1, 2, 1],
    [4095, 0, 2, 1],
    [-1, -4, 4, 1],
  ]
  for (const [y, values] of samples.entries())
    for (const [k, v] of values.entries())
      view.setFloat32(dataOffset + 4 * ((7 + y) * 4 + k), v, true)
  const one = {
    ...measure,
    roi: { x: 1, y: 0, width: 1, height: 7 },
    peakA: point(503),
    backgroundA: point(502),
    peakB: point(501),
    backgroundB: point(500),
    saturation: 4095,
    take: 10,
    above: 0,
  }
  const { places, citations } = await cite(bytes, { measure: one })
  expect(places?.rows).toMatchObject([
    { x: 1, y: 0, ratio: 4, stage: { x: 1, y: 0, unit: 'µm' } },
    { x: 1, y: 6, ratio: 1 },
  ])
  expect(places?.answer).toEqual({ visited: 7, matches: 2, invalid: 5, other: 0 })
  expect(places?.table?.match(/"\r\n/gu)).toHaveLength(5)
  expect(places?.invalid.map((p) => p.reason)).toEqual(
    ['Background A', 'Peak B', 'Peak B', 'Missing', 'saturation'].map((s) =>
      expect.stringContaining(s),
    ),
  )
  const gap = citations[5]
  if (!gap) throw Error('Missing citation')
  expect(gap.value).toBeUndefined()
  expect((await openCitation(gap, { file: bytes })).same).toBe('yes')
  view.setFloat32(dataOffset + 4 * 11 * 4, 8, true)
  expect((await openCitation(gap, { file: bytes })).same).not.toBe('yes')
})

it('reads one row of an ENVI cube and checks its data file and missing sample', async () => {
  const header = new TextEncoder().encode(
    'ENVI\nsamples = 3\nlines = 1\nbands = 4\nfile type = ENVI Standard\ndata type = 12\ninterleave = bip\nbyte order = 0\ndata ignore value = 65534\nwavelength = {510,500,470,450}\nwavelength units = nm\n',
  )
  const data = new Uint8Array(new Uint16Array([9, 1, 3, 1, 9, 1, 65534, 1, 65535, 1, 4, 1]).buffer)
  const options = { name: 'test.hdr', companions: [{ name: 'test.bin', input: data }] }
  const result = await cite(header, {
    ...options,
    measure: {
      ...measure,
      datasetId: 'raster',
      spectralAxis: 'channel',
      unit: 'nm',
      roi: { x: 0, y: 0, width: 3, height: 1 },
      peakA: point(510),
      backgroundA: point(500),
      peakB: point(470),
      backgroundB: point(450),
      take: 3,
    },
  })
  expect(result.places?.rows).toMatchObject([{ ratio: 4 }])
  expect(result.places?.invalid).toMatchObject([
    { x: 1, reason: expect.stringContaining('Missing') },
    { x: 2, reason: expect.stringContaining('saturation') },
  ])
  const first = result.citations[0]
  if (!first) throw Error('Missing citation')
  expect((await openCitation(first, { file: header, ...options })).same).toBe('yes')
  data[10] = 4
  expect((await openCitation(first, { file: header, ...options })).same).not.toBe('yes')
})

it('saves spectra for run and for a job and checks the CSV', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'places-'))
  try {
    const output = join(dir, 'out')
    const q = { ...measure, roi: { x: 1, y: 0, width: 2, height: 1 }, take: 2 }
    await command(
      [
        'run',
        '--reader',
        'wdf',
        '--input',
        file,
        '--request',
        JSON.stringify(q),
        '--output',
        output,
      ],
      new AbortController().signal,
    )
    const csv = await readFile(join(output, 'spectra.csv'), 'utf8')
    expect(await readFile(join(output, 'places.csv'), 'utf8')).toMatch(/^column,row,/u)
    expect(csv).toContain('"1,0","2,0"')
    const job = join(dir, 'job')
    const result = await collectFolder([file], job, {
      values: { peaks: { measure: q, each: 'place', unit: '1', max: 2 } },
    })
    expect(result.outside).toBe(2)
    expect(
      (await checkFolder(job, { input: 'tests/fixtures/scientific-containers' })).same.yes,
    ).toBe(2)
    const path = join(job, 'pictures/raman.wdf/peaks.csv')
    expect(await readFile(path, 'utf8')).toEqual(csv)
    await writeFile(path, 'changed')
    expect(
      (await checkFolder(job, { input: 'tests/fixtures/scientific-containers' })).same.no,
    ).toBe(1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('reports BCF offsets and separates EDS places without a denominator', async () => {
  const file = 'tests/fixtures/scientific-containers/bcf-map.bcf'
  const { places, citations } = await cite(file, {
    measure: {
      ...measure,
      datasetId: 'map/0',
      spectralAxis: 'energy',
      unit: 'keV',
      roi: { x: 0, y: 0, width: 3, height: 2 },
      peakA: point(0.25),
      backgroundA: point(0.375),
      peakB: point(0.5),
      backgroundB: point(0.625),
      above: 0,
      take: 2,
    },
  })
  expect(places?.answer).toEqual({ visited: 6, matches: 3, invalid: 3, other: 0 })
  expect(places?.warnings.join(' ')).toContain('offsets')
  expect(places?.rows[1]).toMatchObject({ stage: { x: 0.5, y: 0, unit: 'µm' }, ratio: 0.3 })
  const cited = citations[1]
  if (!cited) throw Error('Missing EDS citation')
  expect((await openCitation(cited, { file })).same).toBe('yes')
})
