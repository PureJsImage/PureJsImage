// One process per input, geometry and strategy. See benchmark/README.md.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import {
  coordinateFrame,
  type PlaneBinding,
  planPatches,
  planRegisteredSpectrum,
  readPatches,
  registerFrames,
  stitchPredictions,
} from '../../src/analysis/registered/index.ts'
import { TiffEncodedCacheSource } from '../../src/codecs/tiff-read.ts'
import { FileSource } from '../../src/node-source.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../../src/scientific/reader.ts'
import { aperioSvsReader } from '../../src/scientific/readers/aperio-svs.ts'
import { bcfReader } from '../../src/scientific/readers/bcf.ts'
import { edaxReader } from '../../src/scientific/readers/edax.ts'
import { withSourceSession } from '../../src/source.ts'
import { hashImageSource } from '../../src/source-identity.ts'
import { CountingImageSource, type SourceReadSnapshot } from '../scientific-readers/sources.ts'

const inputs = {
  bcf: {
    name: 'bcf/bruker-30x30-instructively-packed-16bit-compressed-bcf/30x30_instructively_packed_16bit_compressed.bcf',
    sha: '2ed9597332ee09e760ccc192f84750c18fa6c260b72e4916ac1939691efa259e',
    reader: bcfReader,
    datasetId: 'map/0',
    // The two AACS member headers at offsets 24888 and 49464 declare one and three zlib blocks.
    openInflates: 4,
  },
  edax: {
    name: 'edax/team-map/spd_map.spd',
    sha: 'd8513ddad21b251fac769bc1e68a85ade785b1959b30b89bb42e95aebbbedf07',
    reader: edaxReader,
    datasetId: 'map',
    openInflates: 0,
  },
  svs: {
    name: 'aperio-svs/cmu-small-region/CMU-1-Small-Region.svs',
    sha: 'ed92d5a9f2e86df67640d6f92ce3e231419ce127131697fbbce42ad5e002c8a7',
    reader: aperioSvsReader,
    datasetId: 'pyramid',
    openInflates: 0,
  },
}

async function reclaim(gc: () => void) {
  let previous = -1
  for (let i = 0; i < 10; i++) {
    await setImmediate()
    gc()
    const memory = process.memoryUsage()
    if (i >= 2 && memory.arrayBuffers === previous) return memory
    previous = memory.arrayBuffers
  }
  throw new Error('ArrayBuffer memory did not stabilize')
}

function transfer(after: SourceReadSnapshot, before?: SourceReadSnapshot) {
  return {
    calls: after.readCalls - (before?.readCalls ?? 0),
    bytes: after.returnedBytes - (before?.returnedBytes ?? 0),
  }
}

function spectra(
  dataset: ScientificDataset,
  binding: PlaneBinding,
  shape: string,
  strategy: string,
) {
  assert(strategy === 'pixel' || strategy === 'grouped')
  const from = coordinateFrame(dataset.descriptor, {
    ...binding,
    fixedIndices: [{ axisId: 'energy', index: 0 }],
  })
  const map = { ...binding, seriesAxis: 'energy' }
  const to = coordinateFrame(dataset.descriptor, map)
  // Deliberate test mapping over the first band. No claim of microscope alignment.
  const registration = registerFrames(from, to, [-1, 0, to.width, 0, 1, 0], {
    kind: 'supplied',
    reference: 'reflected first bin',
  })
  assert(['tiny', 'edge', 'sparse', 'dense'].includes(shape))
  const geometry =
    shape === 'sparse'
      ? {
          kind: 'polygon',
          points: [
            { x: 0, y: 0 },
            { x: 2, y: 0 },
            { x: 30, y: 28 },
            { x: 30, y: 30 },
          ],
        }
      : shape === 'edge'
        ? { kind: 'rectangle', x: to.width - 3, y: to.height - 2, width: 5, height: 7 }
        : {
            kind: 'rectangle',
            x: 0,
            y: 0,
            width: shape === 'tiny' ? 1 : 30,
            height: shape === 'tiny' ? 1 : 30,
          }
  const roi = {
    schemaVersion: 1,
    id: 'mask',
    axisIds: ['x', 'y'],
    fixedIndices: [{ axisId: 'energy', index: 0 }],
    coordinateSpace: 'pixel',
    geometry,
  }
  const windows = [
    { name: 'A', unit: 'bin', from: 90, to: 180 },
    { name: 'B', unit: 'bin', from: 140, to: 290 },
  ]
  const plan = planRegisteredSpectrum(
    { dataset, binding: map },
    registration,
    { roi, windows },
    { tileWidth: strategy === 'pixel' ? 1 : 256 },
  )
  return async () => {
    const result = await plan.run()
    assert(result.included > 0 && result.invalid === 0)
    const hash = createHash('sha256')
    for (const tile of plan.region.masks()) hash.update(tile.data)
    hash.update(result.spectrum)
    hash.update(JSON.stringify(result.totals))
    return {
      signature: hash.digest('hex'),
      outputBytes: result.spectrum.byteLength + 8 * windows.length,
      included: result.included,
      totals: result.totals,
      plan: plan.costs,
      ...result.observed,
      decompressions: 0,
    }
  }
}

async function patches(
  dataset: ScientificDataset,
  binding: PlaneBinding,
  shape: string,
  strategy: string,
) {
  assert(shape === 'small' || shape === 'full')
  assert(strategy === 'direct' || strategy === 'cached')
  // CMU-1 Small Region base IFD tags 322/323 specify 240 x 240 JPEG tiles.
  let decodes = 0
  const counted: ScientificDataset = {
    descriptor: dataset.descriptor,
    readPlane(request) {
      const tiles = (start = 0, length = 1) =>
        Math.ceil((start + length) / 240) - Math.floor(start / 240)
      decodes += tiles(request.x, request.width) * tiles(request.y, request.height)
      return dataset.readPlane(request)
    },
  }
  const plan = await planPatches(
    counted,
    {
      binding,
      ...(shape === 'small' ? { extent: { x: 0, y: 0, width: 503, height: 457 } } : {}),
      size: [128, 128],
      overlap: [32, 32],
      halo: 8,
      spacing: { x: 1, y: 1, unit: 'pixel' },
      channels: [0],
      sampling: 'nearest',
      dtype: 'native',
      kind: 'intensity',
      layout: 'HWC',
      padding: { mode: 'edge' },
    },
    {
      maxWorkingBytes: 6 * 1024 * 1024,
      ...(strategy === 'cached'
        ? { tileCache: { size: [240, 240] as const, maxBytes: 4 * 1024 * 1024 } }
        : {}),
    },
  )
  return async () => {
    decodes = 0
    let peakOwnedBytes = 0
    let cache: import('../../src/analysis/registered/index.ts').ImagePatch['cache']
    let calls = 0,
      decodedSamples = 0,
      logicalBytes = 0,
      outputBytes = 0
    const hash = createHash('sha256')
    async function* predict() {
      for await (const patch of readPatches(counted, plan)) {
        peakOwnedBytes = Math.max(peakOwnedBytes, patch.reads.ownedArrayBytes)
        cache = patch.cache
        calls += patch.reads.tiles
        logicalBytes += patch.reads.bytes
        decodedSamples += patch.reads.samples
        yield patch
      }
    }
    const result = await stitchPredictions(
      plan,
      predict(),
      (tile) => {
        assert(tile.weights.every((w) => w === 1))
        outputBytes += tile.data.byteLength + tile.weights.byteLength
        hash
          .update(JSON.stringify([tile.x, tile.y, tile.width, tile.height]))
          .update(tile.data)
          .update(tile.weights)
      },
      { kind: 'scores', policy: 'core', maxWorkingBytes: 512 * 1024 },
    )
    assert.equal(result.covered, plan.width * plan.height)
    return {
      signature: hash.digest('hex'),
      outputBytes,
      included: result.covered,
      plan: { count: plan.count, patchBytes: plan.workingBytes, stitchBytes: result.workingBytes },
      calls,
      decodedSamples,
      logicalBytes,
      decompressions: decodes,
      peakOwnedBytes,
      cache,
    }
  }
}

const [folder, kind, shape, strategy] = process.argv.slice(2)
const gc = globalThis.gc
assert(
  gc && folder && shape && strategy && (kind === 'bcf' || kind === 'edax' || kind === 'svs'),
  'Use node --expose-gc with CORPUS_SCIENCE_DIR bcf|edax|svs SHAPE STRATEGY',
)
const input = inputs[kind]
const file = await FileSource.open(join(folder, input.name))
await withSourceSession(file, async () => {
  const identity = new CountingImageSource(file)
  const before = performance.now()
  assert.equal((await hashImageSource(identity)).digest, input.sha)
  const identityMs = performance.now() - before
  const source = new CountingImageSource(file)
  const encoded = kind === 'svs' ? new TiffEncodedCacheSource(source) : undefined
  const baseline = await reclaim(gc)
  const start = performance.now()
  const doc = await new ScientificReaderRegistry([input.reader]).open({
    primary: { id: 'primary', source: encoded ?? source },
    readerId: input.reader.descriptor.id,
  })
  try {
    const dataset = await doc.openDataset(input.datasetId)
    const planning = performance.now()
    const binding: PlaneBinding = {
      sourceId: input.sha,
      datasetId: input.datasetId,
      displayAxes: ['x', 'y'],
      fixedIndices: [],
    }
    const run =
      kind === 'svs'
        ? await patches(dataset, binding, shape, strategy)
        : spectra(dataset, binding, shape, strategy)
    const planMs = performance.now() - planning
    const open = transfer(source.snapshot)
    const rows: unknown[] = []
    let signature: string | undefined
    for (const phase of ['cold', 'warm']) {
      const memory = await reclaim(gc)
      const prior = source.snapshot
      const cache = encoded?.stats
      const t = performance.now()
      const result = await run()
      const ms = performance.now() - t
      const final = process.memoryUsage()
      const peakRss = process.resourceUsage().maxRSS * 1024
      const stats = encoded?.stats
      signature ??= result.signature
      assert.equal(result.signature, signature)
      rows.push({
        phase,
        ms,
        peakRss,
        memory,
        final,
        transfer: transfer(source.snapshot, prior),
        encoded:
          stats && cache
            ? {
                hits: stats.hits - cache.hits,
                misses: stats.misses - cache.misses,
                bytes: stats.residentBytes,
              }
            : undefined,
        ...result,
      })
    }
    console.log(
      JSON.stringify({
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpu: cpus()[0]?.model,
        kind,
        sha: input.sha,
        shape,
        strategy,
        identity: { ms: identityMs, ...transfer(identity.snapshot) },
        baseline,
        open: { ms: planning - start, ...open, inflates: input.openInflates },
        planMs,
        rows,
      }),
    )
  } finally {
    await doc.close?.()
  }
})
