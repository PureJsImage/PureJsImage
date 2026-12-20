import type { ScientificDataset } from '../../../../src/scientific/dataset.ts'
import { createEdaxReader } from '../../../../src/scientific/readers/edax.ts'
import { createNrrdReader } from '../../../../src/scientific/readers/nrrd.ts'
import { BlobSource } from '../../../../src/source.ts'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

// Both files put energy first. A plane of energy × X reads contiguous spectra
// in one row of the map instead of fetching the same row once for every bin.
async function readCounts(map: ScientificDataset, signal: AbortSignal) {
  const [energy, x, y] = map.descriptor.axes
  if (!energy || !x || !y || energy.unit !== 'keV' || energy.coordinates.type !== 'linear')
    throw new Error('Select a map with a calibrated energy axis.')
  const {
    length: bins,
    coordinates: { origin, step },
  } = energy
  const width = x.length,
    height = y.length
  const { sampleType } = map.descriptor
  if (sampleType !== 'uint8' && sampleType !== 'uint16')
    throw new Error('This view needs unsigned 8-bit or 16-bit counts.')
  const length = width * height * bins
  if (
    width > 512 ||
    height > 512 ||
    bins > 4096 ||
    length * (sampleType === 'uint8' ? 1 : 2) > 64 * 1024 * 1024
  )
    throw new Error('This view fits up to 512 × 512 pixels, 4,096 bins and 64 MiB of counts.')
  const counts = sampleType === 'uint8' ? new Uint8Array(length) : new Uint16Array(length)
  // Sum the map independently of the SPC as the blocks arrive. Each pixel
  // has at most 4,096 unsigned 16-bit bins, but a whole bin can exceed 32 bits.
  const whole = new Float64Array(bins)
  const totals = new Uint32Array(width * height)
  for (let row = 0; row < height; row++) {
    for await (const block of map.readPlane({
      displayAxes: [energy.id, x.id],
      fixedIndices: [{ axisId: y.id, index: row }],
      signal,
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let col = 0; col < block.height; col++) {
        const pixel = row * width + block.y + col
        const start = pixel * bins + block.x
        const offset = col * block.stride
        if (sampleType === 'uint8')
          counts.set(block.data.subarray(offset, offset + block.width), start)
        else {
          // Scientific raster blocks use canonical big-endian bytes.
          for (let i = 0; i < block.width; i++) counts[start + i] = view.getUint16(offset + i * 2)
        }
        let total = 0
        for (let i = 0; i < block.width; i++) {
          const count = counts[start + i] ?? 0
          const bin = block.x + i
          whole[bin] = (whole[bin] ?? 0) + count
          total += count
        }
        totals[pixel] = (totals[pixel] ?? 0) + total
      }
      block.release?.()
    }
  }
  return { width, height, bins, origin, step, counts, whole, totals }
}

type Counts = Awaited<ReturnType<typeof readCounts>>

export async function openAlloy(signal: AbortSignal) {
  const response = await fetch('/demo-data/scientific/alloy/fig10-crop.nrrd', {
    signal,
    integrity: 'sha256-qAMtm+z7k0kUOYB0JSIQBQJDw7Lyqt07FokJwW7iSN8=',
  })
  if (!response.ok) throw new Error('Could not download the Figure 10 crop.')
  const reader = createNrrdReader({
    limits: { maxHeaderBytes: 2048, maxInputBytes: 400_000, maxDecodedBytes: 4_505_600 },
  })
  const doc = await reader.open({
    primary: { id: 'fig10-crop.nrrd', source: new BlobSource(await response.blob()) },
    signal,
  })
  const data = await readCounts(await doc.openDataset('array'), signal)
  // NRRD axis mins give the original detector indices at the top left.
  return { ...data, x: 184, y: 64, stored: undefined }
}

export async function openEdax(files: readonly File[], signal: AbortSignal) {
  const spd = files.find((file) => /\.spd$/iu.test(file.name))
  const spc = files.find((file) => /\.spc$/iu.test(file.name))
  if (!spd || !spc || files.length !== 2)
    throw new Error('Choose one SPD and its matching SPC together.')
  if (spd.size > 64 * 1024 * 1024 + 1068)
    throw new Error('This view fits up to 64 MiB of SPD counts.')
  const doc = await createEdaxReader({ spectrum: { name: spc.name } }).open({
    primary: { id: 'map', name: spd.name, source: new BlobSource(spd) },
    companions: {
      async resolve(request) {
        if (request.kind === 'role' && request.relativeName === spc.name)
          return { id: 'spc', name: spc.name, source: new BlobSource(spc) }
      },
    },
    signal,
  })
  const data = await readCounts(await doc.openDataset('map'), signal)
  const spectrum = await doc.openDataset('spectrum')
  if (!spectrum.readSeries) throw new Error('Cannot read the stored spectrum.')
  const stored = new Uint32Array(spectrum.descriptor.axes[0]?.length ?? 0)
  for await (const block of spectrum.readSeries({ axisId: 'energy', fixedIndices: [], signal })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.length; i++) stored[block.start + i] = view.getUint32(i * 4)
    block.release?.()
  }
  return { ...data, x: 0, y: 0, stored }
}

export type Detector = Awaited<ReturnType<typeof openAlloy | typeof openEdax>>

export function spectrumIn(map: Counts, box: Box) {
  const { width, height, bins, counts } = map
  // For large boxes, subtract the gaps between selected rows from the
  // whole spectrum. Moving a nearly full box then only reads the margins.
  const outside = box.width * box.height * 2 > width * height
  const result = outside ? map.whole.slice() : new Float64Array(bins)
  const sign = outside ? -1 : 1
  function accumulate(first: number, end: number) {
    for (let start = first * bins; start < end * bins; start += bins) {
      for (let i = 0; i < bins; i++) result[i] = (result[i] ?? 0) + sign * (counts[start + i] ?? 0)
    }
  }
  let previousEnd = 0
  for (let y = box.y; y < box.y + box.height; y++) {
    const first = y * width + box.x
    if (outside) accumulate(previousEnd, first)
    else accumulate(first, first + box.width)
    previousEnd = first + box.width
  }
  if (outside) accumulate(previousEnd, width * height)
  return result
}

export function sum(
  values: Uint8Array | Uint16Array | Float64Array | Uint32Array,
  start = 0,
  stop = values.length,
) {
  let total = 0
  for (let i = start; i < stop; i++) total += values[i] ?? 0
  return total
}

export function windowMap(map: Counts, start: number, stop: number) {
  if (start === 0 && stop === map.bins) return map.totals
  const values = new Uint32Array(map.width * map.height)
  for (let p = 0; p < values.length; p++) {
    const index = p * map.bins
    values[p] = sum(map.counts, index + start, index + stop)
  }
  return values
}
