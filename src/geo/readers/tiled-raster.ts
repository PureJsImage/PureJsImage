import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificConversion,
  type ScientificDataset,
  type ScientificMetadataObject,
} from '../../scientific/dataset.ts'
import { storageCounter } from '../../scientific/plane-storage.ts'
import {
  arrayDocument,
  type ScientificOpenContext,
  type ScientificReaderDescriptor,
} from '../../scientific/reader.ts'
import {
  type GeoAffineTransform,
  type GeoColorInterpretation,
  type GeoDiagnostic,
  geoRasterSchemaVersion,
  normalizeGeoSpatialReference,
} from '../contracts.ts'
import type { GeoRasterDocument } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'

export interface TiledRaster {
  readonly width: number
  readonly height: number
  readonly tileWidth: number
  readonly tileHeight: number
  readonly type: 'uint8' | 'uint16' | 'float64' | 'float32' | 'int32'
  readonly bands: readonly GeoColorInterpretation[]
  readonly bandNames?: readonly string[]
  readonly organization?: 'contiguous' | 'tiled' | 'stripped'
  readonly diagnostics?: readonly GeoDiagnostic[]
  readonly transform: GeoAffineTransform | undefined
  readonly noData: number | undefined
  readonly unit?: string
  readonly epsg?: number
  readonly compression: string
  /** Omit for samples with no byte order. */
  readonly little?: boolean
  readonly metadata: ScientificMetadataObject
  readonly conversion?: ScientificConversion
  /** Each level halves the width and height, rounding up. */
  readonly resolutionLevels?: number
  // Return only the logical rectangle of an edge tile, in canonical byte order.
  readTile(
    index: number,
    width: number,
    height: number,
    options: AbortOptions,
    scale: number,
  ): Promise<Uint8Array>
}

// A tile boundary between reduced pixels can make the tile sizes uneven.
export function levelTileShape(
  {
    width,
    height,
    tileWidth,
    tileHeight,
  }: Pick<TiledRaster, 'width' | 'height' | 'tileWidth' | 'tileHeight'>,
  level: number,
) {
  const scale = 2 ** level
  if ((tileWidth % scale && tileWidth < width) || (tileHeight % scale && tileHeight < height))
    return
  return [Math.ceil(tileWidth / scale), Math.ceil(tileHeight / scale)] as const
}

export function tileDataset(grid: TiledRaster, band?: number): ScientificDataset {
  const { width, height, type, noData, bands, tileWidth: tw, tileHeight: th } = grid
  const levels = []
  for (let level = 0; level < (grid.resolutionLevels ?? 1); level++) {
    const scale = 2 ** level
    levels.push({
      level,
      axisLengths: [
        { axisId: 'x', length: Math.ceil(width / scale) },
        { axisId: 'y', length: Math.ceil(height / scale) },
      ],
    })
    if (scale >= width && scale >= height) break
  }
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', kind: 'space', length: width, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: height, coordinates: { type: 'index' } },
    ],
    sampleType: type,
    components: bands
      .map((color, i) => {
        // One band on its own is a measurement, also when the file calls it red.
        const shown = band === undefined && /^(?:red|green|blue|alpha)$/u.test(color)
        return {
          id: grid.bandNames?.[i] ?? color,
          kind: shown ? color : 'scalar',
          ...(grid.conversion ? { conversion: grid.conversion } : {}),
        }
      })
      .filter((_, i) => band === undefined || band === i),
    ...(noData === undefined ? {} : { noDataValue: noData }),
    metadata: grid.metadata,
    levels,
    capabilities: {
      regionReads: true,
      resolutionLevels: levels.length > 1,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const bytes = rasterSampleBytes(type)
  const channels = descriptor.components.length
  const format = Object.freeze({ sampleType: type, channels, planar: false })
  const counts = storageCounter()
  return {
    descriptor,
    storage: {
      counts,
      async plane({ resolutionLevel = 0 }) {
        const tile = levelTileShape(grid, resolutionLevel)
        if (tile) return { tile, forward: false }
      },
    },
    async *readPlane(request) {
      const {
        x,
        y,
        width: w,
        height: h,
        resolutionLevel,
      } = normalizeScientificPlaneReadRequest(descriptor, request)
      const scale = 2 ** resolutionLevel
      const xEnd = x + w,
        yEnd = y + h
      const startX = Math.floor((x * scale) / tw),
        startY = Math.floor((y * scale) / th)
      const lastX = Math.floor(((xEnd - 1) * scale) / tw),
        lastY = Math.floor(((yEnd - 1) * scale) / th)
      if ((lastX - startX + 1) * (lastY - startY + 1) > 1_048_576)
        throw limitExceeded('Too many raster tiles in one region')
      const cols = Math.ceil(width / tw)
      for (let ty = startY; ty <= lastY; ty++)
        for (let tx = startX; tx <= lastX; tx++) {
          throwIfAborted(request.signal)
          const left = Math.ceil((tx * tw) / scale),
            top = Math.ceil((ty * th) / scale)
          const tileWidth = Math.ceil(Math.min((tx + 1) * tw, width) / scale) - left,
            tileHeight = Math.ceil(Math.min((ty + 1) * th, height) / scale) - top
          if (!tileWidth || !tileHeight) continue
          const data = await grid.readTile(ty * cols + tx, tileWidth, tileHeight, request, scale)
          counts.tiles++
          throwIfAborted(request.signal)
          const pixelBytes = bands.length * bytes
          if (data.byteLength !== tileWidth * tileHeight * pixelBytes)
            throw invalidInput('Incorrect decoded raster tile size')
          const bx = Math.max(x, left),
            by = Math.max(y, top)
          const bw = Math.min(xEnd, left + tileWidth) - bx,
            bh = Math.min(yEnd, top + tileHeight) - by
          const stride = channels * bytes * bw
          const full = bw === tileWidth && bh === tileHeight && channels === bands.length
          const out = full ? data : new Uint8Array(stride * bh)
          if (!full) {
            // Maps without an affine expose one array per band. Pick that band's
            // sample bytes from each interleaved pixel.
            const pick = band !== undefined && bands.length > 1
            let offset =
              ((by - top) * tileWidth + bx - left) * pixelBytes + (pick ? band * bytes : 0)
            for (let row = 0; row < bh; row++, offset += tileWidth * pixelBytes) {
              const at = row * stride
              if (!pick) out.set(data.subarray(offset, offset + stride), at)
              else if (bytes === 1)
                for (let col = 0; col < bw; col++)
                  out[at + col] = data[offset + col * pixelBytes] ?? 0
              else
                for (let col = 0; col < bw; col++)
                  for (let k = 0; k < bytes; k++)
                    out[at + col * bytes + k] = data[offset + col * pixelBytes + k] ?? 0
            }
          }
          yield { x: bx, y: by, width: bw, height: bh, stride, format, data: out }
        }
    },
  }
}

export async function tiledRasterDocument(
  context: ScientificOpenContext,
  reader: ScientificReaderDescriptor,
  id: string,
  grid: TiledRaster,
): Promise<GeoRasterDocument> {
  const { metadata, bands, noData, type, transform } = grid
  const base = {
    reader: Object.freeze({ id: reader.id, version: reader.version }),
    format: reader.format,
    metadata,
  }
  if (!transform) {
    const arrays = bands.map((name, i) => ({ id: name, name, dataset: tileDataset(grid, i) }))
    return Object.freeze({
      ...base,
      ...(bands[0] === 'palette'
        ? { note: 'The samples are palette indexes, not brightness.' }
        : {}),
      pixelSpace: await arrayDocument(context, reader, arrays, metadata),
      datasets: Object.freeze([]),
      async openDataset() {
        throw invalidInput('Raster has no map transform. Read pixelSpace instead.')
      },
    })
  }
  const arrays = await arrayDocument(
    context,
    reader,
    [{ id: 'grid', name: reader.format, dataset: tileDataset(grid) }],
    metadata,
  )
  const dataset = createGeoDatasetFromScientific(await arrays.openDataset('grid'), {
    id: 'grid',
    pixelRegistration: 'pixel-is-area',
    pixelToWorld: transform,
    spatialReference: normalizeGeoSpatialReference({
      schemaVersion: geoRasterSchemaVersion,
      coordinateSystemType: grid.epsg === 4326 ? 'geographic' : grid.epsg ? 'projected' : 'unknown',
      ...(grid.epsg ? { authority: 'EPSG', code: grid.epsg } : {}),
      formalAxes: [],
      applicationAxes: { x: { name: 'X' }, y: { name: 'Y' } },
      evidence: [{ kind: 'embedded', sourceId: context.primary.id, locator: id, metadata }],
      state: grid.epsg ? 'complete' : 'unknown',
      confidence: grid.epsg ? 1 : 0,
      diagnostics: grid.epsg
        ? []
        : [
            {
              severity: 'warning',
              code: 'unknown-crs',
              message:
                'The raster has an affine but the coordinate reference has not been resolved.',
              path: 'header',
            },
          ],
    }),
    ...(noData === undefined ? {} : { noData: { kind: 'scalar', value: noData } }),
    bands: bands.map((colorInterpretation, sourceComponentIndex) => ({
      sourceComponentIndex,
      name: grid.bandNames?.[sourceComponentIndex] ?? colorInterpretation,
      dataType: type,
      colorInterpretation,
      categorical: colorInterpretation === 'palette',
      ...(noData === undefined ? {} : { noData }),
      ...(grid.unit ? { unit: grid.unit } : {}),
    })),
    sourceFormat: { id, name: reader.format },
    ...(grid.diagnostics ? { diagnostics: grid.diagnostics } : {}),
    formatEvidence: metadata,
    storage: {
      organization: grid.organization ?? 'tiled',
      ...(grid.organization === 'contiguous'
        ? {}
        : { chunkShape: [grid.tileHeight, grid.tileWidth] }),
      compression: grid.compression,
      byteOrder:
        grid.little === undefined ? 'not-applicable' : grid.little ? 'little-endian' : 'big-endian',
      metadata,
    },
  })
  return Object.freeze({
    ...base,
    datasets: Object.freeze([
      Object.freeze({
        id: 'grid',
        name: reader.format,
        descriptor: dataset.descriptor,
        diagnostics: dataset.descriptor.diagnostics,
      }),
    ]),
    async openDataset(key: string, options?: AbortOptions) {
      throwIfAborted(options?.signal ?? context.signal)
      if (key !== 'grid') throw invalidInput('Unknown raster grid')
      return dataset
    },
  })
}
