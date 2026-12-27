import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificDataset,
  ScientificMetadataObject,
  ScientificPlaneReadRequest,
  ScientificSpatialReference,
} from '../dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
} from '../dataset.ts'
import { scientificResourceHints } from '../names.ts'
import { sameStorage } from '../plane-storage.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReaderDescriptor,
  ScientificResource,
} from '../reader.ts'
import { createScientificDatasetIdentity, identifyScientificDataset } from '../reader.ts'
import { inheritSpectralStorage, packedSpectra } from '../spectra-source.ts'

export { scientificResourceHints }

export const resourceHasHint = (
  resource: Readonly<ScientificResource>,
  extensions: readonly string[],
  mediaTypes: readonly string[],
): boolean => {
  const { extension, mediaType } = scientificResourceHints(resource)
  return (
    (extension !== undefined && extensions.includes(extension)) ||
    (mediaType !== undefined && mediaTypes.includes(mediaType))
  )
}

export const descriptorWithFormatMetadata = (
  dataset: ScientificDataset,
  key: string,
  formatMetadata: ScientificMetadataObject,
  spatialReference?: ScientificSpatialReference,
): ScientificDataset => {
  const readSeries = dataset.readSeries
  const metadata = normalizeScientificMetadataObject({
    ...(dataset.descriptor.metadata ?? {}),
    [key]: formatMetadata,
  })
  const descriptor: NormalizedScientificDatasetDescriptor = normalizeScientificDatasetDescriptor({
    ...dataset.descriptor,
    ...(spatialReference ? { spatialReference } : {}),
    metadata,
  })
  const wrapped = Object.freeze({
    descriptor,
    ...sameStorage(dataset),
    readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      return dataset.readPlane(request)
    },
    ...(readSeries === undefined
      ? {}
      : {
          readSeries(request: Parameters<typeof readSeries>[0]) {
            return readSeries.call(dataset, request)
          },
        }),
  })
  inheritSpectralStorage(dataset, wrapped)
  const packed = packedSpectra.get(dataset)
  if (packed) packedSpectra.set(wrapped, packed)
  return wrapped
}

interface SingleDatasetDocumentOptions {
  readonly context: Readonly<ScientificOpenContext>
  readonly reader: ScientificReaderDescriptor
  readonly metadata: ScientificMetadataObject
  readonly dataset: ScientificDataset
  readonly datasetId: string
  readonly datasetName?: string
  readonly resources?: readonly Pick<ScientificResource, 'id' | 'source'>[]
}

export const singleDatasetDocument = async (
  options: Readonly<SingleDatasetDocumentOptions>,
): Promise<ScientificDocument> => {
  const metadata = normalizeScientificMetadataObject(options.metadata)
  const identity = await createScientificDatasetIdentity({
    reader: options.reader,
    datasetId: options.datasetId,
    resources: options.resources ?? [options.context.primary],
  })
  const dataset = identifyScientificDataset(options.dataset, identity)
  const summary = Object.freeze({
    id: options.datasetId,
    ...(options.datasetName === undefined ? {} : { name: options.datasetName }),
    descriptor: dataset.descriptor,
    identity,
  })
  return Object.freeze({
    reader: Object.freeze({ id: options.reader.id, version: options.reader.version }),
    format: options.reader.format,
    metadata,
    datasets: Object.freeze([summary]),
    async openDataset(id: string, openOptions?: Readonly<AbortOptions>) {
      const signal = openOptions?.signal ?? options.context.signal
      throwIfAborted(signal)
      if (id !== options.datasetId) {
        throw invalidInput(`Unknown ${options.reader.format} dataset ${id}`)
      }
      return dataset
    },
  })
}

export { arrayDocument } from '../reader.ts'

/** Say which arrays of the file are not listed. */
export const leftOutNote = (leftOut: readonly string[]) => {
  const more = leftOut.length - 8
  const named = leftOut.slice(0, 8).map((item) => item.slice(0, 200))
  return leftOut.length
    ? `Not listed: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`
    : ''
}
