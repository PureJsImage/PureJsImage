import type { ConvertPixels } from '../convert/types.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import type { DrawnPage } from '../picture.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../scientific/dataset.ts'
import type { Session, SessionInput } from './inspect.ts'
import { inspectionLimits } from './limits.ts'
import { SessionMeter } from './source.ts'
import type { InspectionOptions } from './types.ts'

/** There are no encoded bytes to probe. Account for the RGB regions the caller reads. */
export const pageInput = (page: DrawnPage | ConvertPixels): SessionInput => ({
  openSession: async (options) =>
    'data' in page
      ? (await import('../convert/pixels.ts')).pixelSession(page, options)
      : pageSession(page, options),
})
async function pageSession(page: DrawnPage, options: InspectionOptions): Promise<Session> {
  const { width, height, dataset, notes } = page
  const descriptor = normalizeScientificDatasetDescriptor(dataset.descriptor)
  const { axes, components, capabilities } = descriptor
  if (
    axes.length !== 2 ||
    axes[0]?.id !== 'x' ||
    axes[0].length !== width ||
    axes[1]?.id !== 'y' ||
    axes[1].length !== height ||
    descriptor.sampleType !== 'uint8' ||
    components.map((c) => c.kind).join() !== 'red,green,blue' ||
    !capabilities.regionReads ||
    typeof dataset.readPlane !== 'function' ||
    !Array.isArray(notes)
  )
    throw invalidInput('Pass the RGB page returned by draw() with its original dimensions.')
  if (options.page !== undefined || options.reader !== undefined || (options.dataset ?? 0) !== 0)
    throw invalidInput('This page is already selected. Leave out page, dataset and reader.')
  const limits = inspectionLimits(options.limits)
  if (width * height > Math.min(limits.maxPixels, limits.maxDecodedBytes / 3))
    throw limitExceeded('Draw a smaller page or region to fit maxPixels and maxDecodedBytes.')
  const meter = new SessionMeter(limits)
  const rgb: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      const region = normalizeScientificPlaneReadRequest(descriptor, request)
      for await (const block of dataset.readPlane(region)) {
        try {
          await meter.band(block.data)
        } catch (error) {
          block.release?.()
          throw error
        }
        yield block
      }
    },
  }
  const { describeDataset } = await import('./describe-dataset.ts')
  const reader = { id: 'purejsimage/pdf-pages', version: '2' }
  const format = 'PDF page'
  const message = notes
    .map(
      ({ kind, count, box }) =>
        `${kind} (${count}) at ${box.x},${box.y},${box.width},${box.height}.`,
    )
    .join(' ')
  return {
    source: {
      size: 0,
      async read() {
        throw invalidInput('Read the drawn page by region.')
      },
    },
    meter,
    inspection: {
      schemaVersion: 1,
      byteLength: 0,
      resources: [],
      limits,
      reader,
      format,
      status: 'open',
      code: 'METADATA_OPEN',
      verified: 'metadata',
      reads: meter.snapshot(),
      datasetCount: 1,
      datasets: [await describeDataset(descriptor, 0)],
      ...(message && { message }),
    },
    opened: {
      kind: 'native',
      sampleNote: message,
      document: {
        reader,
        format,
        metadata: {},
        datasets: [
          {
            id: 'page',
            descriptor,
            identity: { kind: 'scientific-dataset', reader, datasetId: 'page', resources: [] },
          },
        ],
        async openDataset() {
          return rgb
        },
      },
    },
  }
}
