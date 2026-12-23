import { throwIfAborted } from '../abort.ts'
import {
  type ScientificDataset,
  type ScientificMetadataObject,
  type ScientificMetadataValue,
  supportsScientificPlaneRead,
} from '../scientific/dataset.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import type { Session } from './inspect.ts'
import type { NativeSelection } from './selection.ts'

function item(
  values: ScientificMetadataValue | undefined,
  index: number,
): ScientificMetadataValue | undefined {
  return Array.isArray(values) ? values[index] : undefined
}

function isObject(value: ScientificMetadataValue | undefined): value is ScientificMetadataObject {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// Use storage geometry only for readers that fetch whole tiles or chunks.
// Contiguous sources can skip directly to each sampled row.
function storageRows(session: Session, { dataset, request, selection }: NativeSelection) {
  const { opened } = session
  if (opened.kind !== 'native') return 1
  const entry = opened.document.datasets[selection.dataset]
  const { resolutionLevel, displayAxes } = request
  const vertical = displayAxes[1]
  if (entry && 'diagnostics' in entry) {
    const { dimensions, levels } = entry.descriptor
    const storage = levels.find((l) => l.sourceResolutionLevel === resolutionLevel)?.storage
    if (storage?.organization === 'chunked' || storage?.organization === 'tiled')
      return storage.chunkShape?.[dimensions.findIndex((d) => d.id === vertical)] ?? 512
    return 1
  }

  const { metadata, axes } = dataset.descriptor
  const axis = axes.findIndex((a) => a.id === vertical)
  const ome = item(metadata?.omeZarrLevels, resolutionLevel)
  if (isObject(ome)) return item(ome.logicalChunkShape, axis)
  if (metadata?.chunkShape) return item(metadata.chunkShape, axis)
  const fits = metadata?.['purejsimage:fits']
  if (isObject(fits)) return item(fits.tileDimensions, axis)
  const philips = metadata?.philips
  if (isObject(philips)) {
    const level = item(philips.levels, resolutionLevel)
    if (isObject(level)) return level.tileHeight
  }
  const tiff = metadata?.['purejsimage:tiff']
  if (isObject(tiff)) {
    const page = item(tiff.pages, 0)
    if (isObject(page)) return page.tileHeight
  }
  const mirax = metadata?.mirax
  if (isObject(mirax)) return mirax.tileHeight
  // These slide readers do not expose tile dimensions on the scientific descriptor.
  switch (opened.document.reader.id) {
    case 'purejsimage/scn':
    case 'purejsimage/ventana':
    case 'purejsimage/aperio-svs':
      return 1024
    case 'purejsimage/ndpi':
      // Indexed NDPI JPEG restart intervals span one eight-row MCU strip.
      return 8
    case 'purejsimage/ome-tiff':
    case 'purejsimage/czi':
      return dataset.descriptor.capabilities.resolutionLevels ? 1024 : 1
    default:
      return 1
  }
}

interface Layout {
  readonly width: number
  readonly height: number
  readonly pixelBytes: number
  readonly maxBandRows: number
}

/** Sample pixel centers from each intersecting band into the packed display grid. */
async function samples(session: Session, native: NativeSelection, layout: Layout) {
  const { width, height, pixelBytes, maxBandRows } = layout
  const { dataset, request } = native
  const { y, signal } = request
  const rows = storageRows(session, native)
  const tileHeight = typeof rows === 'number' && Number.isSafeInteger(rows) && rows > 0 ? rows : 1
  const bandRows = Math.min(tileHeight, maxBandRows, request.height)
  const stride = request.width * pixelBytes
  const band = new Uint8Array(stride * bandRows)
  const offsets = new Uint32Array(width)
  for (let i = 0; i < width; i++)
    offsets[i] = Math.floor(((i + 0.5) * request.width) / width) * pixelBytes
  const data = new Uint8Array(width * height * pixelBytes)
  const sourceY = (j: number) => y + Math.floor(((j + 0.5) * request.height) / height)
  let out = 0
  let j = 0
  while (j < height) {
    throwIfAborted(signal)
    const top = sourceY(j)
    const end = top + Math.min(bandRows, tileHeight - (top % tileHeight))
    let next = j + 1
    while (next < height && sourceY(next) < end) next++
    const readHeight = sourceY(next - 1) - top + 1
    await copyNativePlane(dataset, { ...request, y: top, height: readHeight }, band, request.width)
    for (; j < next; j++) {
      const row = (sourceY(j) - top) * stride
      for (let i = 0; i < width; i++) {
        const offset = row + (offsets[i] ?? 0)
        for (let b = 0; b < pixelBytes; b++) data[out++] = band[offset + b] ?? 0
      }
    }
  }
  return data
}

/** Sample the columns of a file that stores its samples column by column. */
async function columns(session: Session, native: NativeSelection, layout: Layout) {
  const { dataset, request } = native
  const { x, y, width: across, height: down } = request
  const { width, height, pixelBytes } = layout
  const [horizontal, vertical] = request.displayAxes
  const displayAxes = [vertical, horizontal] as const
  const stored = await dataset.storage?.plane(request)
  if (
    stored?.tile[0] !== 1 ||
    stored.tile[1] < down ||
    down * pixelBytes > 8 * 1024 * 1024 ||
    !supportsScientificPlaneRead(dataset.descriptor, displayAxes)
  )
    return
  const turned = { ...request, displayAxes, x: y, y: x, width: down, height: across }
  const size = { ...layout, width: height, height: width }
  const from = await samples(session, { ...native, request: turned }, size)
  const data = new Uint8Array(from.length)
  let out = 0
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const at = (i * height + j) * pixelBytes
      for (let b = 0; b < pixelBytes; b++) data[out++] = from[at + b] ?? 0
    }
  return data
}

export async function sampleGrid(session: Session, native: NativeSelection, layout: Layout) {
  const { dataset, request } = native
  const { x, y } = request
  const { width, height, pixelBytes } = layout
  const { descriptor } = dataset
  const data = (await columns(session, native, layout)) ?? (await samples(session, native, layout))
  // Reuse the scalar renderer's validity, range and palette logic on the sampled bytes.
  const sampled: ScientificDataset = {
    descriptor,
    async *readPlane() {
      yield {
        x,
        y,
        width,
        height,
        stride: width * pixelBytes,
        format: {
          channels: descriptor.components.length,
          sampleType: descriptor.sampleType,
          planar: false,
        },
        data,
      }
    },
  }
  return { dataset: sampled, request: { ...request, width, height }, data }
}
