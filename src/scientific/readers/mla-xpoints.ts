import { throwIfAborted } from '../../abort.ts'
import { crc32 } from '../../codecs/crc32.ts'
import { decodePackBits } from '../../codecs/packbits.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { IncrementalSha256, imageSourceIdentity } from '../../source-identity.ts'
import { positiveInteger } from '../dataset.ts'
import {
  arrayDocument,
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificResource,
} from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { checkExtent, indexAxis, microscopyLimits, uint64, viewOf } from './microscopy-shared.ts'

export const mlaXpointsReaderDescriptor = Object.freeze({
  id: 'purejsimage/mla-xpoints',
  version: '1.0.0',
  format: 'FEI / Thermo MLA xpoints',
  extensions: Object.freeze(['xpoints']),
  mediaTypes: Object.freeze(['application/x-mla-xpoints']),
  capabilities: Object.freeze({ resources: 'companion-set', datasets: 'multiple', axes: 'ranked' }),
})

export interface MlaXpointsOptions {
  /** Pin the original when reopening a saved index selection. */
  readonly sha256?: string
  readonly jkf?: { readonly name: string; readonly sha256?: string }
  /** One 44-byte entry per measurement. Hard cap 1,048,576 records. */
  readonly maxRecords?: number
}
const fields = ['x', 'y', 'width', 'height', 'bseMode', 'bseFraction', 'bins', 'offset', 'bytes']
const headerBytes = 80
const pageRecords = 1024
const words = 11
const key = (view: DataView, offset: number) =>
  view.getUint8(offset) === 0x5a &&
  view.getUint16(offset + 2, true) === 3 &&
  view.getUint16(offset + 4, true) === 2
function recordSize(view: DataView, offset: number) {
  if (!key(view, offset)) throw unsupportedOperation('Expected MLA xpoints record version 3.2')
  const bins = view.getUint16(offset + 70, true)
  const length = view.getUint32(offset + 76, true)
  if (!bins || (length !== bins && length !== bins * 2))
    throw unsupportedOperation('Expected uint8 or uint16 MLA counts')
  return headerBytes + length
}

// Offsets, byte lengths, checksums, packed XY and WH, BSE fields, bin counts and optional join.
class RecordIndex {
  readonly pages: Uint32Array[] = []
  size = 0
  minBins = 65536
  maxBins = 0
  closed = false

  row(i: number) {
    if (this.closed) throw invalidInput('Closed MLA index. Reopen the original pair.')
    const page = this.pages[Math.floor(i / pageRecords)]
    if (!page || i < 0 || i >= this.size) throw invalidInput('Invalid MLA record number')
    const at = (i % pageRecords) * words
    return page.subarray(at, at + words)
  }

  add(data: Uint8Array, offset: number, limit: number) {
    if (this.size === limit) throw limitExceeded('MLA offset index exceeds maxRecords')
    if (this.size % pageRecords === 0) this.pages.push(new Uint32Array(pageRecords * words))
    this.size++
    const row = this.row(this.size - 1)
    const view = viewOf(data)
    const n = view.getUint16(70, true)
    if (!Number.isFinite(view.getFloat32(48, true)) || !Number.isFinite(view.getFloat32(52, true)))
      throw invalidInput('Invalid MLA backscatter values')
    row[0] = offset
    row[1] = data.length
    row[2] = crc32(data)
    row[3] = view.getUint32(12, true)
    row[4] = view.getUint32(40, true)
    row[5] = view.getUint32(48, true)
    row[6] = view.getUint32(52, true)
    row[7] = n
    this.maxBins = Math.max(n, this.maxBins)
    this.minBins = Math.min(n, this.minBins)
  }

  atOffset(offset: number) {
    let start = 0,
      end = this.size
    while (start < end) {
      const mid = (start + end) >>> 1
      const row = this.row(mid)
      if (row[0] === offset) return row
      if ((row[0] ?? 0) < offset) start = mid + 1
      else end = mid
    }
    throw invalidInput('JKF points to an unknown xpoints record')
  }

  close() {
    this.closed = true
    this.pages.length = 0
  }
}

// Bind the public dataset identity to the bytes scanned by this index. The
// original resource can be a mutable memory view or a metadata-only file.
function indexedResource({ id, source }: ScientificResource, digest: string): ScientificResource {
  return {
    id,
    source: {
      size: source.size,
      read: source.read.bind(source),
      [imageSourceIdentity]: () => ({
        kind: 'content',
        strength: 'strong',
        stability: 'content-addressed',
        algorithm: 'sha256',
        digest,
        size: source.size,
      }),
    },
  }
}

async function buildIndex(context: ScientificOpenContext, index: RecordIndex, maxRecords: number) {
  const { source } = context.primary
  if (source.size > 0xffffffff)
    throw limitExceeded('MLA xpoints index requires offsets below 4 GiB')
  const hash = new IncrementalSha256()
  let offset = 0
  // Hash only complete records. At a chunk boundary reread the unfinished tail, at most 131149 bytes.
  while (offset < source.size) {
    throwIfAborted(context.signal)
    const data = await readExactly(source, offset, Math.min(1048576, source.size - offset), context)
    const view = viewOf(data)
    let p = 0
    while (p + headerBytes <= data.length) {
      const bytes = recordSize(view, p)
      if (p + bytes > data.length) break
      index.add(data.subarray(p, p + bytes), offset + p, maxRecords)
      p += bytes
    }
    if (!p) throw truncatedInput('Truncated MLA xpoints record')
    hash.update(data.subarray(0, p))
    offset += p
  }
  if (!index.size) throw invalidInput('Empty MLA xpoints file')
  return hash.digest()
}

function joinJkf(data: Uint8Array, index: RecordIndex, signal?: AbortSignal) {
  const view = viewOf(data)
  const u = (p: number) => view.getUint32(p, true)
  if (data.length < 0x120 || u(0) !== 0x44b4a || uint64(view, 16) !== data.length)
    throw unsupportedOperation('Expected a complete JKF v4 companion')
  function block(p: number, end: number, type: number, header: number) {
    checkExtent(p, header, end)
    if (u(p + 4) !== type) throw unsupportedOperation('Unexpected JKF X-Ray block')
    const length = uint64(view, p + 8)
    if (length < header) throw invalidInput('Undersized JKF block')
    checkExtent(p, length, end)
    return p + length
  }
  let frame = block(0x120, data.length, 0xc1c, 16),
    joined = 0
  let decoded = 0
  while (frame < data.length - 2) {
    throwIfAborted(signal)
    const end = block(frame, data.length, 0x5dc, 96)
    const number = u(frame + 16),
      count = u(frame + 24),
      width = u(frame + 40),
      height = u(frame + 44)
    let p = frame + 96
    for (let j = 0; j < count; j++) {
      const next = block(p, end, 0x64a, 64)
      const left = u(p + 36),
        top = u(p + 40),
        right = u(p + 44),
        bottom = u(p + 48)
      const image = p + 64
      const points = block(image, next, 0xa28, 40)
      const stride = u(image + 24)
      if (
        left >= right ||
        top >= bottom ||
        right > width ||
        bottom > height ||
        u(image + 16) !== right - left ||
        u(image + 20) !== bottom - top ||
        stride < right - left ||
        uint64(view, image + 28) !== points - image - 40
      )
        throw invalidInput('JKF particle image bounds disagree')
      const expanded = (bottom - top) * stride
      decoded += expanded
      if (expanded > 16777216 || decoded > 536870912)
        throw limitExceeded('JKF particle images exceed decode budget')
      if (points < next) {
        checkExtent(points, 16, next)
        const n = u(points + 12)
        if (
          u(points + 4) !== 0xa64 ||
          u(points + 8) !== next - points ||
          16 + 64 * n !== next - points
        )
          throw invalidInput('Invalid JKF observation table')
        const labels = decodePackBits(data.subarray(image + 40, points), expanded, true)
        for (let i = 0; i < n; i++) {
          const q = points + 16 + 64 * i
          const row = index.atOffset(uint64(view, q + 8))
          const x = u(q + 20),
            y = u(q + 24)
          const xy = row[3] ?? 0,
            wh = row[4] ?? 0
          if (
            row[10] ||
            u(q + 16) !== row[1] ||
            x !== (xy & 65535) ||
            y !== xy >>> 16 ||
            u(q + 40) !== (wh & 65535) ||
            u(q + 44) !== wh >>> 16 ||
            u(q + 56) !== row[5] ||
            u(q + 60) !== row[6] ||
            x < left ||
            y < top ||
            x >= right ||
            y >= bottom
          )
            throw invalidInput('Duplicate or mismatched JKF observation')
          row[8] = number
          row[9] = u(p)
          row[10] = 1 + (labels[(y - top) * stride + x - left] ?? 0)
          joined++
        }
      }
      p = next
    }
    if (p !== end) throw invalidInput('JKF particle count disagrees with frame')
    frame = end
  }
  if (
    joined !== index.size ||
    (frame !== data.length && (frame !== data.length - 2 || view.getUint16(frame, true) !== 65535))
  )
    throw invalidInput('Incomplete JKF to xpoints join')
}

function pointValues(row: Uint32Array) {
  const xy = row[3] ?? 0,
    wh = row[4] ?? 0
  const floats = new Float32Array(row.buffer, row.byteOffset, words)
  return [
    xy & 65535,
    xy >>> 16,
    wh & 65535,
    wh >>> 16,
    floats[5],
    floats[6],
    row[7],
    row[0],
    row[1],
    row[8],
    row[9],
    (row[10] ?? 0) - 1,
  ]
}

function tableSource(
  input: ImageSource,
  index: RecordIndex,
  width: number,
  sampleBytes: number,
  points: boolean,
): ImageSource {
  const size = index.size * width * sampleBytes
  return {
    size,
    async read(offset, length, options) {
      checkExtent(offset, length, size)
      if (offset % sampleBytes || length % sampleBytes || length > microscopyLimits.maxRegionBytes)
        throw invalidInput('Invalid MLA table extent')
      const result = new Uint8Array(length)
      const out = viewOf(result)
      let start = offset / sampleBytes,
        end = start + length / sampleBytes,
        p = 0
      while (start < end) {
        throwIfAborted(options?.signal)
        const row = index.row(Math.floor(start / width))
        const first = start % width
        const n = Math.min(width - first, end - start)
        if (points) {
          const values = pointValues(row)
          for (let j = first; j < first + n; j++, p += 8) out.setFloat64(p, values[j] ?? Number.NaN)
        } else {
          const bytes = await readExactly(input, row[0] ?? 0, row[1] ?? 0, options)
          if (index.closed || crc32(bytes) !== row[2]) {
            index.close()
            throw invalidInput('MLA record changed. Reopen and rebuild the index.')
          }
          const bins = row[7] ?? 0
          const view = viewOf(bytes)
          const wide = bytes.length - headerBytes === bins * 2
          for (let j = first; j < first + n; j++, p += sampleBytes) {
            const v =
              j >= bins
                ? 65536
                : wide
                  ? view.getUint16(headerBytes + 2 * j, true)
                  : view.getUint8(headerBytes + j)
            if (sampleBytes === 2) out.setUint16(p, v)
            else out.setUint32(p, v)
          }
        }
        start += n
      }
      return result
    },
  }
}

function hasRecord(bytes: Uint8Array) {
  if (bytes.length < headerBytes) return false
  const view = viewOf(bytes)
  const n = view.getUint16(70, true),
    size = view.getUint32(76, true)
  return key(view, 0) && n > 0 && (size === n || size === 2 * n)
}

/** Reopen after any change. No index or grain labels are shared across acquisitions. */
export function createMlaXpointsReader(options: MlaXpointsOptions = {}): ScientificReader {
  const limit = positiveInteger(options.maxRecords ?? 1048576, 'maxRecords')
  if (limit > 1048576) throw limitExceeded('MLA offset index exceeds 44 MiB')
  const reader: ScientificReader = {
    descriptor: mlaXpointsReaderDescriptor,
    matchesHeader: hasRecord,
    async probe(context) {
      const { source } = context.primary
      if (source.size < headerBytes) return { confidence: 0 }
      const header = await readExactly(source, 0, headerBytes, context)
      return {
        confidence: hasRecord(header) && recordSize(viewOf(header), 0) <= source.size ? 0.98 : 0,
      }
    },
    async open(context) {
      const { primary } = context
      const index = new RecordIndex()
      const digest = await buildIndex(context, index, limit)
      if (options.sha256 !== undefined && digest !== options.sha256)
        throw invalidInput('MLA xpoints identity mismatch')
      const indexed = indexedResource(primary, digest)
      const resources = [indexed]
      let jkf: string | null = null
      if (options.jkf) {
        const relativeName = normalizeScientificRelativeName(options.jkf.name)
        const resource = await context.companions?.resolve(
          { kind: 'role', role: 'x-ray-index', relativeName },
          context,
        )
        const name = resource?.name?.normalize('NFC')
        if (
          !resource ||
          (name !== undefined &&
            (relativeName.includes('/') ? name : name.split('/').at(-1)) !== relativeName)
        )
          throw invalidInput('Missing selected JKF X-Ray companion')
        if (resource.source.size > 67108864) throw limitExceeded('JKF companion exceeds 64 MiB')
        const data = await readExactly(resource.source, 0, resource.source.size, context)
        const hash = new IncrementalSha256()
        hash.update(data)
        jkf = hash.digest()
        if (options.jkf.sha256 !== undefined && jkf !== options.jkf.sha256)
          throw invalidInput('MLA JKF identity mismatch')
        joinJkf(data, index, context.signal)
        resources.push(indexedResource(resource, jkf))
      }
      const record = indexAxis('record', index.size)
      const labels = jkf ? [...fields, 'frame', 'particle', 'grain'] : fields
      const variable = index.maxBins !== index.minBins
      const common = {
        dataOffset: 0,
        sourceLittleEndian: false,
        spectralSeries: true,
        limits: microscopyLimits,
      }
      const points = createContiguousArrayDataset({
        ...common,
        source: tableSource(primary.source, index, labels.length, 8, true),
        axes: [
          {
            id: 'field',
            kind: 'index',
            length: labels.length,
            coordinates: { type: 'labels', values: labels },
          },
          record,
        ],
        sourceSampleType: 'float64',
        components: [{ id: 'value', kind: 'scalar' }],
        planePairs: [['field', 'record']],
      })
      const spectra = createContiguousArrayDataset({
        ...common,
        source: tableSource(primary.source, index, index.maxBins, variable ? 4 : 2, false),
        axes: [indexAxis('energy', index.maxBins, 'spectral'), record],
        sourceSampleType: variable ? 'uint32' : 'uint16',
        ...(variable ? { noDataValue: 65536 } : {}),
        components: [{ id: 'counts', kind: 'intensity', unit: 'counts' }],
        planePairs: [['energy', 'record']],
      })
      return arrayDocument(
        context,
        mlaXpointsReaderDescriptor,
        [
          { id: 'spectra', name: 'Counts by observation', dataset: spectra, resources: [indexed] },
          { id: 'points', name: 'Observation table', dataset: points, resources },
        ],
        {
          mla: {
            sha256: digest,
            jkf,
            records: index.size,
            indexBytes: index.pages.length * pageRecords * words * 4,
            coordinates: 'raw frame pixels',
            calibration: 'unknown',
          },
        },
        () => index.close(),
      )
    },
  }
  return Object.freeze(reader)
}
export const mlaXpointsReader = createMlaXpointsReader()
