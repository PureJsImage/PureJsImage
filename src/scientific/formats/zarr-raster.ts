import { combineAbortSignals, throwIfAborted } from '../../abort.ts'
import { limitExceeded } from '../../errors.ts'
import { type RasterBlock, rasterSampleBytes } from '../../raster.ts'
import type { ZarrArrayMetadata, ZarrStore, ZarrStoreLimits } from '../../zarr/core.ts'
import { readZarrPlane, zarrPlaneStorage } from '../../zarr/plane.ts'
import {
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisIndex,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesBlock,
  type ScientificSeriesReadRequest,
  type ScientificStoragePlane,
} from '../dataset.ts'
import { storageCounter } from '../plane-storage.ts'
import { normalizeScientificSeriesReadRequest } from '../series.ts'

export const createZarrRasterDataset = (
  store: ZarrStore,
  image: ZarrArrayMetadata,
  descriptor: NormalizedScientificDatasetDescriptor,
  lifetime: AbortSignal,
  limits: Readonly<
    Pick<ZarrStoreLimits, 'maxDecodedChunkBytes'> & { maxRegionBytes: number; rowsPerBlock: number }
  >,
): ScientificDataset => {
  const names = descriptor.axes.map(({ id }) => id)
  const sampleBytes = rasterSampleBytes(image.dataType)
  const maxBytes = Math.min(limits.maxRegionBytes, limits.maxDecodedChunkBytes)
  const format = Object.freeze({ sampleType: descriptor.sampleType, channels: 1, planar: false })

  const counts = storageCounter()
  const planeAxes = ([horizontal, vertical]: readonly [string, string]) => ({
    horizontal: names.indexOf(horizontal),
    vertical: names.indexOf(vertical),
  })
  const fixedStart = (fixedIndices: readonly ScientificAxisIndex[]) => {
    const start = names.map(() => 0)
    for (const { axisId, index } of fixedIndices) start[names.indexOf(axisId)] = index
    return start
  }

  return Object.freeze({
    descriptor,
    storage: {
      counts,
      async plane({ displayAxes }: Readonly<ScientificStoragePlane>) {
        return zarrPlaneStorage(image, planeAxes(displayAxes))
      },
    },
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
      const plane = normalizeScientificPlaneReadRequest(descriptor, request)
      const stride = plane.width * sampleBytes
      if (!Number.isSafeInteger(stride) || stride > maxBytes) {
        throw limitExceeded('Zarr row exceeds the block byte limit')
      }
      yield* readZarrPlane(
        store,
        image,
        planeAxes(plane.displayAxes),
        fixedStart(plane.fixedIndices),
        plane,
        { maxBytes, rowsPerBlock: limits.rowsPerBlock, sampleType: descriptor.sampleType },
        counts,
        combineAbortSignals(lifetime, plane.signal),
      )
    },
    async *readSeries(
      request: Readonly<ScientificSeriesReadRequest>,
    ): AsyncIterable<ScientificSeriesBlock> {
      const series = normalizeScientificSeriesReadRequest(descriptor, request)
      const size = Math.floor(maxBytes / sampleBytes)
      if (size < 1) throw limitExceeded('Zarr sample exceeds the block byte limit')
      const signal = combineAbortSignals(lifetime, series.signal)
      throwIfAborted(signal)
      const axis = names.indexOf(series.axisId)
      const start = fixedStart(series.fixedIndices)
      const shape = names.map(() => 1)
      const session = store.createReadSession(counts)
      try {
        for (let offset = 0; offset < series.length; offset += size) {
          throwIfAborted(signal)
          const length = Math.min(size, series.length - offset)
          start[axis] = series.start + offset
          shape[axis] = length
          const data = await store.readRegion(image, start, shape, signal, session)
          throwIfAborted(signal)
          yield Object.freeze({
            start: series.start + offset,
            length,
            data,
            format,
            release() {
              data.fill(0)
            },
          })
        }
      } finally {
        session.release()
      }
    },
  })
}
