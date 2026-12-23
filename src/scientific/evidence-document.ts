import { type AbortOptions, throwIfAborted } from '../abort.ts'
import { failureCode } from '../errors.ts'
import type { EvidenceContext, EvidenceManagedLease } from '../evidence.ts'
import type { RasterBlock } from '../raster.ts'
import { drainSourceEvidenceDependencies, type ImageSource } from '../source.ts'
import type {
  ScientificDataset,
  ScientificPlaneReadRequest,
  ScientificSeriesBlock,
  ScientificSeriesReadRequest,
} from './dataset.ts'
import { sameStorage } from './plane-storage.ts'
import {
  getScientificDatasetIdentity,
  identifyScientificDataset,
  type ScientificDocument,
} from './reader.ts'
import { packedSpectra, spectralStorage } from './spectra-source.ts'

const evidenceRasterBlock = (
  block: RasterBlock,
  evidence: EvidenceContext,
  category: string,
): RasterBlock => {
  if (block.release === undefined) return block
  const lease: EvidenceManagedLease = evidence.allocate(category, block.data.byteLength)
  let released = false
  return Object.freeze({
    ...block,
    release: (): void => {
      if (released) return
      released = true
      try {
        block.release?.()
      } finally {
        lease.release()
      }
    },
  })
}

const evidenceSeriesBlock = (
  block: ScientificSeriesBlock,
  evidence: EvidenceContext,
  category: string,
): ScientificSeriesBlock => {
  if (block.release === undefined) return block
  const lease: EvidenceManagedLease = evidence.allocate(category, block.data.byteLength)
  let released = false
  return Object.freeze({
    ...block,
    release: (): void => {
      if (released) return
      released = true
      try {
        block.release?.()
      } finally {
        lease.release()
      }
    },
  })
}

const evidenceDataset = (
  dataset: ScientificDataset,
  source: ImageSource,
  evidence: EvidenceContext,
): ScientificDataset => {
  const scope = evidence.child('scientific-dataset')
  scope.operation({
    operationId: 'scientific-dataset-selection',
    phase: 'planned',
  })
  const wrapped: ScientificDataset = {
    descriptor: dataset.descriptor,
    ...sameStorage(dataset),
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
      const plane = scope.child('scientific-plane')
      plane.operation({ operationId: 'scientific-plane-read', phase: 'start' })
      let blockIndex = 0
      try {
        for await (const block of dataset.readPlane(request)) {
          const outputId = `scientific-plane-block:${blockIndex}`
          const inputIds = source[drainSourceEvidenceDependencies]?.() ?? []
          plane.operation({ operationId: 'scientific-source-block', phase: 'complete' })
          plane.dependency({ outputId, inputIds, granularity: 'block' })
          blockIndex += 1
          yield evidenceRasterBlock(block, plane, 'scientific-canonical-block')
        }
        plane.operation({ operationId: 'scientific-plane-read', phase: 'complete' })
      } catch (error) {
        if (request.signal?.aborted === true) {
          plane.cancellation('scientific-plane-read')
          plane.operation({ operationId: 'scientific-plane-read', phase: 'cancelled' })
        } else {
          plane.operation({
            operationId: 'scientific-plane-read',
            phase: 'failed',
            failureCode: failureCode(error),
          })
        }
        throw error
      }
    },
    ...(dataset.readSeries === undefined
      ? {}
      : {
          async *readSeries(
            request: Readonly<ScientificSeriesReadRequest>,
          ): AsyncIterable<ScientificSeriesBlock> {
            const series = scope.child('scientific-series')
            series.operation({ operationId: 'scientific-series-read', phase: 'start' })
            let blockIndex = 0
            try {
              for await (const block of dataset.readSeries?.(request) ?? []) {
                const outputId = `scientific-series-block:${blockIndex}`
                const inputIds = source[drainSourceEvidenceDependencies]?.() ?? []
                series.operation({ operationId: 'scientific-source-block', phase: 'complete' })
                series.dependency({ outputId, inputIds, granularity: 'block' })
                blockIndex += 1
                yield evidenceSeriesBlock(block, series, 'scientific-canonical-block')
              }
              series.operation({ operationId: 'scientific-series-read', phase: 'complete' })
            } catch (error) {
              if (request.signal?.aborted === true) {
                series.cancellation('scientific-series-read')
                series.operation({ operationId: 'scientific-series-read', phase: 'cancelled' })
              } else {
                series.operation({
                  operationId: 'scientific-series-read',
                  phase: 'failed',
                  failureCode: failureCode(error),
                })
              }
              throw error
            }
          },
        }),
  }
  const layout = spectralStorage.get(dataset)
  if (layout) {
    const runs = scope.child('scientific-spectra')
    let block = 0
    spectralStorage.set(wrapped, {
      ...layout,
      evidence: runs,
      async read(x, y, k, bytes, signal, nearby) {
        const operationId = 'scientific-spectrum-run'
        runs.operation({ operationId, phase: 'start' })
        try {
          const input = await layout.read(x, y, k, bytes, signal, nearby)
          throwIfAborted(signal)
          const inputIds = layout.resource?.[drainSourceEvidenceDependencies]?.() ?? []
          runs.dependency({
            outputId: `scientific-spectrum-run:${block++}`,
            inputIds,
            granularity: 'block',
          })
          runs.operation({ operationId, phase: 'complete' })
          return input
        } catch (error) {
          layout.resource?.[drainSourceEvidenceDependencies]?.()
          if (signal?.aborted) {
            runs.cancellation(operationId)
            runs.operation({ operationId, phase: 'cancelled' })
          } else {
            runs.operation({
              operationId,
              phase: 'failed',
              failureCode: failureCode(error),
            })
          }
          throw error
        }
      },
    })
  }
  const packed = packedSpectra.get(dataset)
  if (packed) {
    const runs = scope.child('scientific-spectra')
    let block = 0
    packedSpectra.set(wrapped, {
      ...packed,
      recordBlock() {
        runs.operation({ operationId: 'scientific-packed-spectra', phase: 'complete' })
        runs.dependency({
          outputId: `scientific-packed-spectra:${block++}`,
          inputIds: source[drainSourceEvidenceDependencies]?.() ?? [],
          granularity: 'block',
        })
      },
    })
  }
  const identity = getScientificDatasetIdentity(dataset)
  return identity === undefined
    ? Object.freeze(wrapped)
    : identifyScientificDataset(wrapped, identity)
}

/** Count what is read and produced through a document that a caller wants evidence for. */
export const evidenceDocument = (
  document: ScientificDocument,
  source: ImageSource,
  evidence: EvidenceContext,
): ScientificDocument => {
  const scope = evidence.child('scientific-document')
  return Object.freeze({
    reader: document.reader,
    format: document.format,
    metadata: document.metadata,
    datasets: document.datasets,
    async openDataset(
      id: string,
      options: Readonly<AbortOptions> = {},
    ): Promise<ScientificDataset> {
      const datasetScope = scope.child('scientific-dataset-open')
      datasetScope.operation({
        operationId: 'scientific-dataset-open',
        phase: 'start',
      })
      try {
        const dataset = await document.openDataset(id, options)
        datasetScope.operation({
          operationId: 'scientific-dataset-open',
          phase: 'complete',
        })
        return evidenceDataset(dataset, source, datasetScope)
      } catch (error) {
        if (options.signal?.aborted === true) {
          datasetScope.cancellation('scientific-dataset-open')
          datasetScope.operation({
            operationId: 'scientific-dataset-open',
            phase: 'cancelled',
          })
        } else {
          datasetScope.operation({
            operationId: 'scientific-dataset-open',
            phase: 'failed',
            failureCode: failureCode(error),
          })
        }
        throw error
      }
    },
    ...(document.close === undefined ? {} : { close: () => document.close?.() }),
  })
}

/** Explicit caller-owned scientific reader registry. Construction has no global side effects. */
