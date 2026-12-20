import {
  planPatches,
  readPatches,
  stitchPredictions,
} from '../../../../src/analysis/registered/index.ts'
import { openZipArchive } from '../../../../src/archive/zip.ts'
import { createTiffReader } from '../../../../src/scientific/readers/tiff.ts'
import { readRasterSample } from '../../../../src/scientific/samples.ts'
import { scalarNoData, usableScalar } from '../../../../src/scientific/scalar-no-data.ts'
import { MemorySource } from '../../../../src/source.ts'

const MiB = 1024 * 1024
const reader = createTiffReader({
  limits: {
    maxWidth: 1024,
    maxHeight: 1024,
    maxFrames: 1,
    maxInputBytes: 4 * MiB,
    maxDecodedBytes: 16 * MiB,
  },
})

async function sample() {
  const response = await fetch('/demo-data/scientific/patches/image76.zip', {
    integrity: 'sha256-38tBb0bWGBg2yTR4jNPgiL3dEx42PjJtgzZ9i8oe5hs=',
  })
  if (!response.ok || !response.body) throw new Error('Could not download the TIFF pair.')
  const bytes = new Uint8Array(1_330_403)
  const stream = response.body.getReader()
  let n = 0
  for (;;) {
    const { done, value } = await stream.read()
    if (done) break
    if (n + value.length > bytes.length) {
      await stream.cancel()
      throw new Error('Unexpected ZIP size.')
    }
    bytes.set(value, n)
    n += value.length
  }
  if (n !== bytes.length) throw new Error('Incomplete ZIP download.')
  const archive = await openZipArchive(new MemorySource(bytes), {
    maxEntries: 3,
    maxMemberBytes: 3 * MiB,
    maxTotalDecodedBytes: 4 * MiB,
  })
  return [await archive.read('signal.tif'), await archive.read('labels.tif')] as const
}

async function inputs(value: unknown) {
  if (value === 'image76') return sample()
  if (!Array.isArray(value) || value.length !== 2)
    throw new Error('Choose both a signal TIFF and a label TIFF.')
  const [first, second]: unknown[] = value
  if (
    !(first instanceof File) ||
    !(second instanceof File) ||
    Math.max(first.size, second.size) > 4 * MiB
  )
    throw new Error('Choose two TIFFs up to 4 MiB each.')
  return [
    new Uint8Array(await first.arrayBuffer()),
    new Uint8Array(await second.arrayBuffer()),
  ] as const
}

async function reconstructPlane(bytes: Uint8Array) {
  const doc = await reader.open({ primary: { id: 'image', source: new MemorySource(bytes) } })
  try {
    const dataset = await doc.openDataset('series-0')
    const { sampleType, components, axes } = dataset.descriptor
    if (
      doc.datasets.length !== 1 ||
      axes.length !== 2 ||
      components.length !== 1 ||
      (sampleType !== 'uint16' && sampleType !== 'uint8')
    )
      throw new Error('Use one single-channel uint16 image and a single-channel uint8 mask.')
    const labels = sampleType === 'uint8'
    const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
    const plan = await planPatches(
      dataset,
      {
        binding: { ...plane, sourceId: labels ? 'labels' : 'signal', datasetId: 'series-0' },
        size: [256, 256],
        halo: 16,
        overlap: [32, 32],
        spacing: { x: 1, y: 1, unit: 'pixel' },
        channels: [0],
        layout: 'HWC',
        dtype: 'native',
        kind: labels ? 'labels' : 'intensity',
        sampling: 'nearest',
        padding: { mode: 'edge' },
      },
      { maxPatches: 36, maxWorkingBytes: 8 * MiB },
    )
    const { width, height } = plan
    const Samples = labels ? Uint8Array : Uint16Array
    const original = new Samples(width * height)
    const stitched = new Samples(width * height)
    const covered = new Uint8Array(width * height)
    // Read the reference in one native plane request, without the patch planner.
    for await (const block of dataset.readPlane({ ...plane, x: 0, y: 0, width, height })) {
      try {
        const { data, stride } = block
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
        for (let y = 0; y < block.height; y++) {
          let i = (block.y + y) * width + block.x
          for (let x = 0; x < block.width; x++, i++) {
            const offset = y * stride + x * original.BYTES_PER_ELEMENT
            original[i] = readRasterSample(data, view, offset, sampleType)
            covered[i] = 1
          }
        }
      } finally {
        block.release?.()
      }
    }
    if (covered.includes(0)) throw new Error('Incomplete reference plane.')
    covered.fill(0)
    const cores: { x: number; y: number; counts: Uint32Array }[] = []
    await stitchPredictions(
      plan,
      readPatches(dataset, plan),
      (tile) => {
        const counts = labels ? new Uint32Array(256) : undefined
        if (counts) cores.push({ x: tile.x, y: tile.y, counts })
        for (let y = 0, p = 0; y < tile.height; y++) {
          let i = (tile.y + y) * width + tile.x
          for (let x = 0; x < tile.width; x++, p++, i++) {
            if (!tile.weights[p]) continue
            if (covered[i] || tile.weights[p] !== 1) throw new Error('Multiple core owners.')
            const v = tile.data[p]
            if (v === undefined) throw new Error('Missing stitched sample.')
            stitched[i] = v
            if (v !== stitched[i]) throw new Error('Stitched sample outside the native range.')
            covered[i] = 1
            if (counts && v) counts[v] = (counts[v] ?? 0) + 1
          }
        }
      },
      { kind: labels ? 'labels' : 'scores', policy: 'core', maxWorkingBytes: 8 * MiB },
    )
    const missing = scalarNoData(dataset.descriptor, 0)
    return { labels, width, height, original, stitched, covered, cores, missing }
  } finally {
    await doc.close?.()
  }
}

export async function reconstructPair(a: Uint8Array, b: Uint8Array) {
  const first = await reconstructPlane(a)
  const second = await reconstructPlane(b)
  const [signal, mask] = first.labels ? [second, first] : [first, second]
  if (signal.labels || !mask.labels)
    throw new Error('Use uint16 for the signal and uint8 for the labels.')
  const { width, height } = signal
  if (width !== mask.width || height !== mask.height)
    throw new Error('The two grids must have the same width and height.')
  const before = new Uint32Array(256),
    after = new Uint32Array(256)
  let changed = 0,
    uncovered = 0,
    foreground = 0,
    peak = 0
  for (let i = 0; i < width * height; i++) {
    const id = mask.original[i] ?? 0,
      next = mask.stitched[i] ?? 0
    if (id && usableScalar(id, mask.missing)) {
      before[id] = (before[id] ?? 0) + 1
      foreground++
    }
    if (next && mask.covered[i]) after[next] = (after[next] ?? 0) + 1
    const intensity = signal.original[i] ?? 0
    if (usableScalar(intensity, signal.missing)) peak = Math.max(peak, intensity)
    if (!signal.covered[i] || !mask.covered[i]) uncovered++
    else if (signal.original[i] !== signal.stitched[i] || id !== next) changed++
  }
  const crossings = mask.cores.filter(({ x, y }) => {
    if (!x || !y) return false
    const p = y * width + x
    const id = mask.original[p]
    return (
      id &&
      usableScalar(id, mask.missing) &&
      mask.original[p - 1] === id &&
      mask.original[p - width] === id &&
      mask.original[p - width - 1] === id
    )
  })
  return {
    signal,
    mask,
    width,
    height,
    before,
    after,
    foreground,
    changed,
    uncovered,
    peak,
    crossings,
  }
}

export type Reconstruction = Awaited<ReturnType<typeof reconstructPair>>
export type PatchReply = { result: Reconstruction } | { error: string }

export async function receive(value: unknown) {
  try {
    const result = await reconstructPair(...(await inputs(value)))
    const { signal, mask } = result
    globalThis.postMessage({ result } satisfies PatchReply, {
      transfer: [
        signal.original.buffer,
        signal.stitched.buffer,
        signal.covered.buffer,
        mask.original.buffer,
        mask.stitched.buffer,
        mask.covered.buffer,
      ],
    })
  } catch (error) {
    globalThis.postMessage({
      error: error instanceof Error ? error.message : 'Could not open the pair.',
    } satisfies PatchReply)
  }
}
