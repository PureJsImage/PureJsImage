import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { decodeJpeg } from '../../codecs/jpeg-decoder-entry.ts'
import { isTiff } from '../../codecs/tiff-signature.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  type ImageLimitOptions,
  resolveLimits,
  validateImageDimensions,
  validateInputSize,
} from '../../limits.ts'
import type { PixelBlock } from '../../pixel.ts'
import { bindImageSourceSignal, type ImageSource, readExactly, readLength } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificResolutionAxisCoordinates,
} from '../dataset.ts'
import {
  type NdpiRestartImage,
  type NdpiRestartTable,
  readNdpiRestartImage,
  readNdpiRestartRegion,
} from '../formats/ndpi-restart.ts'
import { ForwardRows } from '../forward-rows.ts'
import { storageCounter } from '../plane-storage.ts'
import type { ArrayDocumentEntry, ScientificOpenContext, ScientificReader } from '../reader.ts'
import { checkFileExtent, uint64, viewOf } from './microscopy-shared.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const ndpiReaderDescriptor = Object.freeze({
  id: 'purejsimage/ndpi',
  version: '1.1.0',
  format: 'Hamamatsu NDPI',
  extensions: Object.freeze(['ndpi']),
  mediaTypes: Object.freeze(['image/x-ndpi']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'pyramid-and-associated-images',
    axes: 'xy',
  }),
})

const isClassic = (bytes: Uint8Array) =>
  bytes.length === 12 && viewOf(bytes).getUint32(0, true) === 0x002a4949

interface Table {
  readonly count: number
  readonly value: number
  readonly bytes: 2 | 4 | 8
}

const readDirectory = async (context: ScientificOpenContext, offset: number) => {
  const source = context.primary.source
  if (offset < 12) throw invalidInput('Invalid NDPI directory offset')
  checkFileExtent(offset, 2, source.size)
  const count = viewOf(await readExactly(source, offset, 2, context)).getUint16(0, true)
  if (count > 512) throw limitExceeded('NDPI directory exceeds 512 tags')
  // NDPI appends one high word per directory entry after the 64-bit next IFD.
  // For inline StripOffsets and StripByteCounts this extends the value itself.
  const highStart = count * 12 + 8
  const extended = source.size > 0xffffffff
  const view = viewOf(
    await readExactly(source, offset + 2, highStart + (extended ? count * 4 : 0), context),
  )
  const tags = new Map<number, number>()
  const tables = new Map<number, Table>()
  let repeatedEncoding = false
  for (let i = 0; i < count; i++) {
    const entry = i * 12
    const tag = view.getUint16(entry, true)
    if (
      ![
        256, 257, 259, 262, 273, 274, 277, 278, 279, 282, 283, 284, 296, 65420, 65421, 65424, 65426,
        65432,
      ].includes(tag)
    )
      continue
    if (tags.has(tag) || tables.has(tag)) {
      // Some scanners repeat compression and photometric tags on their non-image region map.
      if (tag !== 259 && tag !== 262) throw invalidInput('Repeated NDPI tag')
      repeatedEncoding = true
    }
    const length = view.getUint32(entry + 4, true)
    const type = view.getUint16(entry + 2, true)
    const pos = entry + 8
    const resolution = tag === 282 || tag === 283
    if (tag === 296 && (type !== 3 || length !== 1)) continue
    if (resolution || tag === 273 || tag === 279 || tag === 65426 || tag === 65432) {
      if (resolution && (type !== 5 || length !== 1)) continue
      if (!length) throw invalidInput('Empty NDPI table')
      if (!resolution && type !== 3 && type !== 4 && type !== 16)
        throw unsupportedOperation('Unsupported NDPI offset type')
      if ((tag === 65426 || tag === 65432) && type !== 4)
        throw unsupportedOperation('NDPI restart tables require 32-bit words')
      const bytes = type === 3 ? 2 : type === 4 ? 4 : 8
      const high = extended ? view.getUint32(highStart + i * 4, true) : 0
      const value = view.getUint32(pos, true) + high * 4294967296
      if (!Number.isSafeInteger(value)) throw limitExceeded('NDPI offset exceeds safe integers')
      if (length * bytes > 4) {
        if (value < 12) throw invalidInput('Invalid NDPI table offset')
        checkFileExtent(value, length * bytes, source.size)
      }
      tables.set(tag, { count: length, bytes, value })
      continue
    }
    if (length !== 1 || (type !== 3 && type !== 4 && type !== 9 && type !== 11))
      throw unsupportedOperation('Unsupported NDPI tag type')
    const value =
      type === 3
        ? view.getUint16(pos, true)
        : type === 4
          ? view.getUint32(pos, true)
          : type === 9
            ? view.getInt32(pos, true)
            : view.getFloat32(pos, true)
    if (!Number.isFinite(value)) throw invalidInput('Invalid NDPI tag value')
    tags.set(tag, value)
  }
  if (repeatedEncoding && tags.get(65421) !== -2) throw invalidInput('Repeated NDPI encoding tag')
  return { tags, tables, next: uint64(view, count * 12) }
}

const stripTable = async (context: ScientificOpenContext, table: Table) => {
  const { count, bytes, value } = table
  const result = new Float64Array(count)
  if (count * bytes <= 4) {
    result[0] = bytes === 4 ? value : value & 65535
    if (count === 2) result[1] = value >>> 16
    return result
  }
  const view = viewOf(await readExactly(context.primary.source, value, count * bytes, context))
  for (let i = 0; i < count; i++) {
    result[i] =
      bytes === 8
        ? uint64(view, i * 8)
        : bytes === 4
          ? view.getUint32(i * 4, true)
          : view.getUint16(i * 2, true)
  }
  return result
}

interface Layer {
  readonly width: number
  readonly height: number
  readonly offsets: Float64Array
  readonly sizes: Float64Array
  readonly rows: number
  readonly lens: number
  readonly x: ScientificResolutionAxisCoordinates
  readonly y: ScientificResolutionAxisCoordinates
  readonly restarts?: NdpiRestartTable
}

const resolutionAxis = async (
  context: ScientificOpenContext,
  ifd: number,
  axisId: 'x' | 'y',
  unit: number | undefined,
  tables: ReadonlyMap<number, Table>,
): Promise<ScientificResolutionAxisCoordinates> => {
  const tag = axisId === 'x' ? 282 : 283
  const resolution = tables.get(tag)
  const micrometres = unit === 3 ? 10000 : unit === 2 ? 25400 : undefined
  if (micrometres && resolution) {
    const value = viewOf(await readExactly(context.primary.source, resolution.value, 8, context))
    const numerator = value.getUint32(0, true)
    const denominator = value.getUint32(4, true)
    if (numerator && denominator) {
      return {
        axisId,
        unit: 'µm',
        coordinates: { type: 'linear', origin: 0, step: (micrometres * denominator) / numerator },
        calibration: {
          kind: 'derived',
          resourceId: context.primary.id,
          locator: `tiff:ifd:${ifd}/tag:${tag},296`,
          formula: `step = ${micrometres} / ${axisId.toUpperCase()}Resolution`,
        },
      }
    }
  }
  return { axisId, coordinates: { type: 'index' } }
}

const spatialAxis = ({ axisId, ...axis }: ScientificResolutionAxisCoordinates, length: number) =>
  ({ id: axisId, name: axisId, kind: 'space', length, ...axis }) as const

const rgb = Object.freeze({ sampleType: 'uint8', channels: 3, planar: false })
export const createNdpiReader = (limits: ImageLimitOptions = {}): ScientificReader => {
  const resolved = resolveLimits(limits)
  return Object.freeze({
    descriptor: ndpiReaderDescriptor,
    // Each JPEG restart interval spans one eight-row MCU strip.
    guide: { tileRows: 8 },
    matchesHeader: isTiff,
    async probe(context: Readonly<ScientificOpenContext>) {
      const header = await context.primary.source.read(0, 12, context)
      const { extensions, mediaTypes } = ndpiReaderDescriptor
      if (!isClassic(header) || !resourceHasHint(context.primary, extensions, mediaTypes))
        return { confidence: 0 }
      const position = Number(viewOf(header).getBigUint64(4, true))
      if (position < 12 || position >= context.primary.source.size) return { confidence: 0 }
      const { tags } = await readDirectory(context, position)
      if (tags.get(65420) !== 1 || !tags.has(65421)) return { confidence: 0 }
      return { confidence: 1, reason: 'NDPI marker and source lens tags' }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const source = context.primary.source
      const header = await readExactly(source, 0, 12, context)
      if (!isClassic(header))
        throw unsupportedOperation('NDPI requires a little-endian classic header')
      let position = uint64(viewOf(header), 4)
      let stripCount = 0
      const seen = new Set<number>()
      const groups = new Map<string, Layer[]>()
      while (position !== 0) {
        throwIfAborted(context.signal)
        if (seen.has(position)) throw invalidInput('Cyclic NDPI directory chain')
        if (seen.size >= 256) throw limitExceeded('Too many NDPI directories')
        seen.add(position)
        const { tags, tables, next } = await readDirectory(context, position)
        position = next
        const lens = tags.get(65421)
        if (tags.get(65420) !== 1 || lens === undefined)
          throw invalidInput('Missing NDPI private tags')
        if (lens === -2) continue
        if ((tags.get(274) ?? 1) !== 1)
          throw unsupportedOperation('NDPI requires top-left TIFF orientation')
        if (
          tags.get(259) !== 7 ||
          ![2, 6].includes(tags.get(262) ?? 0) ||
          (tags.get(277) ?? 3) !== 3 ||
          (tags.get(284) ?? 1) !== 1
        )
          throw unsupportedOperation('NDPI requires RGB or YCbCr JPEG strips')
        const width = tags.get(256) ?? 0
        const height = tags.get(257) ?? 0
        const rows = tags.get(278) ?? height
        const starts = tables.get(273)
        const counts = tables.get(279)
        if (
          !Number.isSafeInteger(width) ||
          !Number.isSafeInteger(height) ||
          !Number.isSafeInteger(rows) ||
          width < 1 ||
          height < 1 ||
          rows < 1
        )
          throw invalidInput('Invalid NDPI image')
        if (
          !starts ||
          !counts ||
          starts.count !== counts.count ||
          starts.count !== Math.ceil(height / rows)
        )
          throw invalidInput('Inconsistent NDPI strip count')
        stripCount += starts.count
        if (stripCount > 262144) throw limitExceeded('NDPI exceeds 262144 strips')
        const offsets = await stripTable(context, starts)
        const sizes = await stripTable(context, counts)
        for (let i = 0; i < starts.count; i++) {
          const start = offsets[i] ?? 0
          const length = sizes[i] ?? 0
          if (start < 12 || length < 4) throw invalidInput('Invalid NDPI strip')
          checkFileExtent(start, length, source.size)
        }
        const low = tables.get(65426)
        const high = tables.get(65432)
        if (high && low?.count !== high.count)
          throw invalidInput('Inconsistent NDPI restart counts')
        if (low && starts.count !== 1)
          throw unsupportedOperation('NDPI restart indexes require one strip')
        const z = tags.get(65424) ?? 0
        const id = lens === -1 ? 'macro' : z === 0 ? 'image' : `focus-${z}`
        const layers = groups.get(id) ?? []
        layers.push({
          width,
          height,
          offsets,
          sizes,
          rows,
          lens,
          x: await resolutionAxis(context, seen.size - 1, 'x', tags.get(296), tables),
          y: await resolutionAxis(context, seen.size - 1, 'y', tags.get(296), tables),
          ...(low ? { restarts: { low, high } } : {}),
        })
        groups.set(id, layers)
      }
      if (!groups.size) throw invalidInput('No NDPI images')
      const arrays: ArrayDocumentEntry[] = []
      for (const [id, layers] of groups) {
        layers.sort((a, b) => b.width - a.width || b.height - a.height)
        // Never expose a second full-resolution acquisition as a reduced level.
        for (const [i, layer] of layers.entries()) {
          const previous = layers[i - 1]
          if (
            previous &&
            (layer.height > previous.height ||
              (layer.width === previous.width && layer.height === previous.height))
          )
            throw invalidInput('NDPI levels must decrease in size within each focus plane')
        }
        const base = layers[0]
        if (!base) throw invalidInput('Missing NDPI base image')
        const descriptor = normalizeScientificDatasetDescriptor({
          schemaVersion: 1,
          axes: [spatialAxis(base.x, base.width), spatialAxis(base.y, base.height)],
          sampleType: 'uint8',
          components: [
            { id: 'red', kind: 'red' },
            { id: 'green', kind: 'green' },
            { id: 'blue', kind: 'blue' },
          ],
          levels: layers.map(({ width, height, x, y }, level) => ({
            level,
            axisCoordinates: [x, y],
            axisLengths: [
              { axisId: 'x', length: width },
              { axisId: 'y', length: height },
            ],
          })),
          metadata: { ndpi: { sourceLens: layers.map((layer) => layer.lens) } },
          capabilities: {
            regionReads: true,
            resolutionLevels: layers.length > 1,
            planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
          },
        })
        const counts = storageCounter()
        const whole = new ForwardRows<PixelBlock>()
        // Restart intervals of a layer, or null when its JPEG has none that can be decoded alone.
        const indexed = new Map<Layer, NdpiRestartImage | null>()
        const restarts = async (layer: Layer, input: ImageSource) => {
          const known = indexed.get(layer)
          if (known !== undefined || !layer.restarts) return known
          const { offsets, sizes, width, height } = layer
          const [start = 0] = offsets
          const [size = 0] = sizes
          const image =
            (await readNdpiRestartImage(
              input,
              start,
              size,
              layer.restarts,
              width,
              height,
              resolved,
            )) ?? null
          indexed.set(layer, image)
          return image
        }
        const openStrip = async (
          layer: Layer,
          index: number,
          input: ImageSource,
          options: AbortOptions,
        ) => {
          const height = Math.min(layer.rows, layer.height - index * layer.rows)
          if (layer.width > 65535 || height > 65535)
            throw unsupportedOperation(
              'Oversized NDPI JPEG requires a baseline 4:4:4 restart index',
            )
          const start = layer.offsets[index] ?? 0
          const size = layer.sizes[index] ?? 0
          validateInputSize(size, resolved)
          const strip: ImageSource = {
            size,
            read(offset, length, options) {
              return input.read(start + offset, readLength(size, offset, length), options)
            },
          }
          const decoder = await decodeJpeg(strip, resolved, options)
          if (
            decoder.width !== layer.width ||
            decoder.height !== height ||
            decoder.pixelFormat !== 'rgb8'
          )
            throw invalidInput('NDPI JPEG does not match directory')
          return decoder
        }
        const dataset: ScientificDataset = {
          descriptor,
          storage: {
            counts,
            async plane({ resolutionLevel = 0 }) {
              const layer = layers[resolutionLevel]
              if (!layer) return
              const image = await restarts(layer, source)
              if (image) return { tile: [image.intervalWidth, 8], forward: false }
              if (layer.offsets.length > 1)
                return { tile: [layer.width, layer.rows], forward: false }
              return (await openStrip(layer, 0, source, {})).storage
            },
          },
          async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
            const selected = normalizeScientificPlaneReadRequest(descriptor, request)
            const { x, y, width, signal } = selected
            const layer = layers[selected.resolutionLevel]
            if (!layer) throw invalidInput('Missing NDPI resolution')
            validateImageDimensions(width, selected.height, 1, resolved, 3)
            const input = bindImageSourceSignal(source, signal)
            const image = await restarts(layer, input)
            if (image && layer.restarts) {
              yield* readNdpiRestartRegion(
                input,
                layer.offsets[0] ?? 0,
                layer.sizes[0] ?? 0,
                layer.restarts,
                image,
                layer.width,
                layer.height,
                selected,
                resolved,
                counts,
              )
              return
            }
            if (layer.offsets.length === 1 && width === layer.width) {
              const blocks = whole.read(layer, selected, layer.height, async function* (y, signal) {
                const strip = await openStrip(layer, 0, bindImageSourceSignal(source, signal), {
                  signal,
                })
                const height = layer.height - y
                yield* strip.decode({ x: 0, y, width, height, signal, counter: counts })
              })
              for await (const block of blocks) yield Object.freeze({ ...block, format: rgb })
              return
            }
            const bottom = y + selected.height
            for (let i = Math.floor(y / layer.rows); i * layer.rows < bottom; i++) {
              throwIfAborted(signal)
              const decoder = await openStrip(layer, i, input, selected)
              const top = i * layer.rows
              const first = Math.max(top, y)
              const height = Math.min(bottom, top + decoder.height) - first
              const one = layer.offsets.length === 1
              if (!one) counts.tiles++
              for await (const block of decoder.decode({
                x,
                y: first - top,
                width,
                height,
                ...(one ? { counter: counts } : {}),
              })) {
                yield Object.freeze({ ...block, x: x + block.x, y: first + block.y, format: rgb })
              }
            }
          },
        }
        const role = id === 'image' ? 'main' : id === 'macro' ? 'overview' : undefined
        arrays.push({ id, name: id, ...(role ? { role } : {}), dataset })
      }
      return arrayDocument(context, ndpiReaderDescriptor, arrays)
    },
  })
}
export const ndpiReader = createNdpiReader()
