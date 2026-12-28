import { createImageLibrary } from '../../../src/browser.ts'
import { allCodecs } from '../../../src/codec-entries/all.ts'
import {
  createEvidenceSession,
  type EvidenceContext,
  explainImage,
  instrumentImageSource,
} from '../../../src/evidence.ts'
import { createOmeZarrHttpContext } from '../../../src/scientific/ome-zarr-http.ts'
import { ScientificReaderRegistry } from '../../../src/scientific/reader.ts'
import { omeZarrReader } from '../../../src/scientific/readers/ome-zarr.ts'
import { tiffReader } from '../../../src/scientific/readers/tiff.ts'
import {
  BlobSource,
  drainSourceEvidenceDependencies,
  type ImageSource,
  readLength,
  sourceReadEvidenceDependencies,
} from '../../../src/source.ts'
import { HttpRangeSource } from '../../../src/sources/http-range.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'
import { isXrayRequest, type XrayAnswer, type XrayResponse } from './xray-types.ts'

// Ask for exactly what the TIFF reader requests, including overlapping reads.
async function tileSource(context: EvidenceContext, signal: AbortSignal): Promise<ImageSource> {
  const url = '/xray/tiles.tif'
  const head = await fetch(url, { method: 'HEAD', signal })
  const size = Number(head.headers.get('content-length'))
  if (!head.ok || !Number.isSafeInteger(size) || size <= 0)
    throw Error('Could not read the sample TIFF size.')
  return {
    size,
    async read(start, length, options) {
      const end = start + readLength(size, start, length)
      if (end === start) return new Uint8Array()
      const range = `${start}-${end - 1}`
      const before = context.nowMicroseconds()
      const response = await fetch(url, {
        headers: { Range: `bytes=${range}` },
        signal,
        cache: 'no-store',
      })
      if (
        response.status !== 206 ||
        response.headers.get('content-range') !== `bytes ${range}/${size}`
      ) {
        await response.body?.cancel()
        throw Error('The server did not return the requested TIFF range.')
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.length !== end - start) throw Error('The TIFF range is incomplete.')
      const id = context.physicalTransfer({
        start,
        end,
        transferredBytes: bytes.length,
        status: response.status,
        durationMicroseconds: context.nowMicroseconds() - before,
        outcome: 'complete',
      })
      if (id) options?.[sourceReadEvidenceDependencies]?.([id])
      return bytes
    },
  }
}

const images = createImageLibrary(allCodecs)
let activeAbort: AbortController | undefined

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (!isDedicatedWorkerMessage(event)) return
  if (!isXrayRequest(event.data)) return
  const request = event.data
  if (request.type === 'cancel') {
    activeAbort?.abort(new DOMException('Raster inspection cancelled', 'AbortError'))
    return
  }
  activeAbort?.abort(new DOMException('Superseded by a newer inspection', 'AbortError'))
  const abort = new AbortController()
  activeAbort = abort
  const post = (answer: XrayAnswer): void =>
    self.postMessage({ ...answer, requestId: request.requestId } satisfies XrayResponse)
  void (async () => {
    const session = createEvidenceSession({
      mode: 'trace',
      limits: { maxEvents: 2_000, maxSerializedBytes: 512 * 1_024, maxSourceRanges: 1_000 },
    })
    const unsubscribe = session.subscribe((evidenceEvent) => {
      post({ type: 'event', event: evidenceEvent })
    })
    try {
      if (request.type === 'open-ome-zarr') {
        const context = await createOmeZarrHttpContext(request.url, {
          evidence: session.context.child('ome-zarr-store'),
          signal: abort.signal,
        })
        try {
          const document = await new ScientificReaderRegistry([omeZarrReader]).open(context)
          const summary = document.datasets[0]
          if (summary === undefined) throw new Error('OME-Zarr store contains no image dataset')
          const dataset = await document.openDataset(summary.id, { signal: abort.signal })
          const horizontal = dataset.descriptor.axes.find((axis) => axis.id === 'x')
          const vertical = dataset.descriptor.axes.find((axis) => axis.id === 'y')
          if (horizontal === undefined || vertical === undefined) {
            throw new Error('OME-Zarr dataset does not expose x and y display axes')
          }
          const fixedIndices = dataset.descriptor.axes
            .filter((axis) => axis.id !== horizontal.id && axis.id !== vertical.id)
            .map((axis) => Object.freeze({ axisId: axis.id, index: 0 }))
          const width = Math.min(horizontal.length, 128)
          const height = Math.min(vertical.length, 128)
          for await (const block of dataset.readPlane({
            displayAxes: [horizontal.id, vertical.id],
            fixedIndices,
            resolutionLevel: 0,
            x: 0,
            y: 0,
            width,
            height,
            signal: abort.signal,
          })) {
            block.release?.()
            break
          }
          await document.close?.()
          context.store.close()
          unsubscribe()
          const report = session.finalize()
          post({
            type: 'report',
            source: { kind: 'remote', size: context.primary.source.size },
            metadata: {
              format: document.format,
              width: horizontal.length,
              height: vertical.length,
            },
            plan: Object.freeze({
              kind: 'scientific-tile',
              reader: `${document.reader.id}@${document.reader.version}`,
              datasetId: summary.id,
              displayAxes: Object.freeze([horizontal.id, vertical.id] as const),
              fixedIndices: Object.freeze(fixedIndices),
              resolutionLevel: 0,
              requestedRegion: Object.freeze({ x: 0, y: 0, width, height }),
              precision: 'native',
              workingMemory: 'bounded-blocks-and-chunks',
            }),
            report,
            decodedPreviewTile: true,
          })
          return
        } finally {
          context.store.close()
        }
      }
      const source =
        request.type === 'open-local'
          ? new BlobSource(request.file)
          : request.type === 'open-tiles'
            ? await tileSource(session.context, abort.signal)
            : await HttpRangeSource.open(request.url, {
                evidence: session.context,
                openSignal: abort.signal,
                lifetimeSignal: abort.signal,
              })
      const instrumented = instrumentImageSource(source, session.context.child('source'))
      if (request.type === 'open-tiles') {
        const doc = await new ScientificReaderRegistry([tiffReader]).open({
          primary: { id: 'tiles', name: 'tiles.tif', source: instrumented },
        })
        const requestedRegion = { x: 2020, y: 2020, width: 64, height: 64 }
        const region = { count: 0, sum: 0, maximum: 0 }
        try {
          const dataset = await doc.openDataset('series-0', { signal: abort.signal })
          for await (const block of dataset.readPlane({
            displayAxes: ['x', 'y'],
            fixedIndices: [],
            ...requestedRegion,
            signal: abort.signal,
          })) {
            try {
              if (block.format.sampleType !== 'uint16') throw Error('Expected 16-bit TIFF samples.')
              const view = new DataView(
                block.data.buffer,
                block.data.byteOffset,
                block.data.byteLength,
              )
              for (let y = 0; y < block.height; y++)
                for (let x = 0; x < block.width; x++) {
                  const value = view.getUint16(y * block.stride + x * 2)
                  region.count++
                  region.sum += value
                  region.maximum = Math.max(region.maximum, value)
                }
            } finally {
              block.release?.()
            }
          }
        } finally {
          await doc.close?.()
        }
        session.context.dependency({
          outputId: 'region:0',
          inputIds: instrumented[drainSourceEvidenceDependencies]?.() ?? [],
          granularity: 'block',
        })
        unsubscribe()
        post({
          type: 'report',
          source: { kind: 'remote', size: source.size },
          metadata: { format: doc.format, width: 4096, height: 4096, bitDepth: 16 },
          plan: {
            kind: 'scientific-tile',
            reader: doc.reader.id,
            datasetId: 'series-0',
            displayAxes: ['x', 'y'],
            fixedIndices: [],
            resolutionLevel: 0,
            requestedRegion,
            precision: 'native',
            workingMemory: 'bounded-blocks-and-chunks',
          },
          report: session.finalize(),
          decodedPreviewTile: true,
          region,
        })
        return
      }
      const image = await images.open(instrumented, { signal: abort.signal })
      const metadata = await image.metadata({ signal: abort.signal })
      const metadataDependencies = instrumented[drainSourceEvidenceDependencies]?.() ?? []
      session.context.dependency({
        outputId: 'metadata-block:0',
        inputIds: metadataDependencies,
        granularity: 'block',
      })
      const plan = await explainImage(image.png(), { signal: abort.signal })
      const planDependencies = instrumented[drainSourceEvidenceDependencies]?.() ?? []
      session.context.dependency({
        outputId: 'plan-block:0',
        inputIds: Object.freeze(['metadata-block:0', ...planDependencies]),
        granularity: 'block',
      })
      if (source instanceof HttpRangeSource) source.clearCache()
      unsubscribe()
      const report = session.finalize()
      post({
        type: 'report',
        source: { kind: request.type === 'open-local' ? 'local' : 'remote', size: source.size },
        metadata: {
          format: metadata.format,
          width: metadata.width,
          height: metadata.height,
          ...(metadata.bitDepth === undefined ? {} : { bitDepth: metadata.bitDepth }),
        },
        plan,
        report,
        decodedPreviewTile: false,
      })
    } catch (cause) {
      unsubscribe()
      try {
        session.finalize(
          cause instanceof DOMException && cause.name === 'AbortError' ? 'cancelled' : 'failed',
        )
      } catch {
        /* Keep the original error. */
      }
      post({ type: 'error', message: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      if (activeAbort === abort) activeAbort = undefined
    }
  })()
})
