import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { validateAnalysisResult } from '../src/analysis/results.ts'
import { allCodecs } from '../src/codec-entries/all.ts'
import { geoReaders } from '../src/geo/readers/all.ts'
import { geoCandidates } from '../src/inspect/geo.generated.ts'
import { readPoint } from '../src/inspect/index.ts'
import { scientificBrowserReaderCatalog } from '../src/scientific/browser-reader-catalog.ts'
import { analysisOperation } from './support/analysis-operations.ts'
import { axis, execute, type Plane } from './support/check-operation.ts'
import { everyFormat } from './support/every-format.ts'
import { photo } from './support/format-inputs.ts'
import { header, reportRow } from './support/format-report.ts'

const [columns, ...rows] = readFileSync('tests/fixtures/analysis-formats.txt', 'utf8')
  .trimEnd()
  .split(/\r?\n/)
  .filter((line) => line && !line.startsWith('#'))
  .map((line) => line.split(/ {2,}/))

it('has exactly one sample and report row per scientific reader, geo reader and codec entry', () => {
  const entries = readdirSync('src/codec-entries', { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && file !== 'web.ts' && file !== 'all.ts')
    .map((file) => file.replaceAll('\\', '/').slice(0, -3))
    .map((id) => (id === 'experimental/heic' ? 'heif' : id === 'jpeg2000' ? 'jp2' : id))
  // Experimental codecs have an entry of their own.
  const separate = ['heif', 'psd']
  expect(allCodecs.some((codec) => separate.includes(codec.format))).toBe(false)
  expect(entries.sort()).toEqual([...allCodecs.map((codec) => codec.format), ...separate].sort())
  const geo = geoCandidates.map((reader) => reader.id)
  expect(geo.sort()).toEqual(geoReaders.map((reader) => reader.descriptor.id).sort())
  const ids = everyFormat.map((sample) => sample.id).sort()
  expect(new Set(ids).size).toBe(ids.length)
  expect(ids).toEqual(
    [
      ...scientificBrowserReaderCatalog.map((reader) => reader.id),
      ...geo,
      ...entries.map((name) => `purejsimage/codecs/${name}`),
    ].sort(),
  )
  expect(columns).toEqual(header)
  expect(rows.map(([name]) => `purejsimage/${name}`).sort()).toEqual(ids)
})

it.each(everyFormat)('$id', async (sample) => {
  expect(sample.pixels.length).toBeGreaterThanOrEqual(2)
  const actual = await reportRow(sample)
  const expected = rows.find(([name]) => name === actual[0])
  assert(expected)
  expect(expected.length).toBe(header.length)
  for (const [i, name] of header.entries()) expect(actual[i], name).toEqual(expected[i])
})

async function statistics(id: string, tileSize: number, maxSamples?: number) {
  const sample = everyFormat.find((item) => item.id === `purejsimage/${id}`)
  assert(sample)
  const input = await sample.open()
  try {
    const { dataset, displayAxes } = input
    assert(displayAxes)
    const plane: Plane = {
      ...input,
      displayAxes,
      width: axis(dataset, displayAxes[0]).length,
      height: axis(dataset, displayAxes[1]).length,
    }
    const { output } = await execute(
      analysisOperation('statistics', maxSamples),
      plane,
      tileSize,
      1024 * 1024,
    )
    assert(Array.isArray(output))
    const collection = validateAnalysisResult(output[0])
    assert(collection.kind === 'collection')
    return new Map(collection.results.map(({ name, result }) => [name, result]))
  } finally {
    await input.close()
  }
}

it('streams the complete 2.75 MiB SRTM plane under a 1 MiB managed memory limit', async () => {
  const result = await statistics('geo/srtm-hgt', 128)
  expect(result.get('finiteCount')).toMatchObject({ value: 1201 * 1201 - 1 })
  expect(result.get('invalidCount')).toMatchObject({ value: 1 })
  expect(result.get('minimum')).toMatchObject({ value: -123 })
  expect(result.get('maximum')).toMatchObject({ value: 0 })
})

it('samples the same percentile positions whatever the tile order of the 4 by 3 GSF grid', async () => {
  const medians = []
  for (const tileSize of [4, 2, 1]) {
    const result = (await statistics('gsf', tileSize, 3)).get('percentiles')
    assert(result?.kind === 'profile')
    expect(result.metadata).toMatchObject({ sampledValues: 3 })
    medians.push(result.series[0]?.values[0])
  }
  expect(new Set(medians).size, String(medians)).toBe(1)
})

// TIFF and JPEG 2000 already have native inspection routes. HEIC is opt-in only.
it.each(allCodecs.filter((codec) => codec.format !== 'tiff' && codec.format !== 'jp2'))(
  'expected failure: ordinary $format photos cannot be measured through inspection',
  async ({ format }) => {
    await expect(
      readPoint(await photo(format), { reader: `codecs/${format}`, x: 0, y: 0 }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message:
        'This is an ordinary picture without measured datasets. Use preview to see it, or convert it to NPY to get the number of every pixel.',
    })
  },
)
