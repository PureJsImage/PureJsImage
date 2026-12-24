import { sourceFacts } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import type { ScientificDatasetRole } from '../scientific/reader.ts'
import { describeImage } from './describe.ts'
import type { Photo } from './discover.ts'
import { imageConstraint } from './limits.ts'
import type { InspectedDataset, InspectedLayers, Inspection } from './types.ts'

export interface Picture extends Pick<Photo, 'codec' | 'metadata' | 'source'> {
  readonly role?: ScientificDatasetRole
}

/** The pictures of a file that holds several, by their "dataset" number. Number 0 is the file. */
export interface Pictures {
  readonly count: number
  open(dataset: number): Picture
  /** The page of the layer list that belongs to a dataset number. */
  readonly layers?: (dataset: number) => Promise<InspectedLayers>
}

/** The picture that the caller chose. */
export function pictureAt(photo: Photo, dataset = 0): Photo {
  if (!dataset) return photo
  const { pictures } = photo.metadata
  if (!pictures && photo.codec[sourceFacts]?.pageSizes && (photo.metadata.frames ?? 1) > 1)
    throw invalidInput(
      `Choose a page with "frame" from 0 to ${(photo.metadata.frames ?? 1) - 1}. Leave out "dataset".`,
    )
  if (!pictures)
    throw invalidInput('This file holds one picture. Set "dataset" to 0 or leave it out.')
  if (dataset >= pictures.count && pictures.layers)
    throw invalidInput(
      `This drawing has no picture at "dataset" ${dataset}. Use 0 to ${pictures.count - 1}. Read the layers from inspect(file) to find their numbers.`,
    )
  if (dataset >= pictures.count)
    throw invalidInput(`"dataset" is ${dataset}. Use 0 to ${pictures.count - 1}.`)
  return { kind: 'image', ...pictures.open(dataset) }
}

/** Why the pixels of a picture cannot be shown. */
export const pictureIssue = ({ metadata, codec }: Photo, limits: Inspection['limits']) =>
  metadata.unsupportedPreview ?? imageConstraint(metadata, limits, codec)

/** One page of the pictures, and the layers that belong to it. */
export async function describePictures(
  photo: Photo,
  start: number,
  pageSize: number,
  limits: Inspection['limits'],
): Promise<Pick<Inspection, 'image' | 'datasetCount' | 'datasets' | 'nextDataset' | 'layers'>> {
  const describe = (item: Photo) =>
    describeImage(item.metadata, !pictureIssue(item, limits), item.native?.components)
  const first = describe(pictureAt(photo, start))
  const { pictures } = photo.metadata
  const { pageSizes } = photo.codec[sourceFacts] ?? {}
  if (!pictures && pageSizes && (photo.metadata.frames ?? 1) > 1) {
    const frameSizes = await pageSizes(photo.source, pageSize)
    return {
      datasetCount: 1,
      ...first,
      datasets: first.datasets.map((item) => ({ ...item, frameSizes })),
    }
  }
  if (!pictures) return { datasetCount: 1, ...first }
  const { count } = pictures
  const datasets: InspectedDataset[] = []
  for (let index = start; index < Math.min(count, start + pageSize); index++) {
    const picture = pictureAt(photo, index)
    const role = index
      ? pictures.open(index).role
      : pictureIssue(photo, limits)
        ? undefined
        : 'main'
    const [entry] = describe(picture).datasets
    if (entry) datasets.push({ ...entry, index, ...(role ? { role } : {}) })
  }
  const layers = await pictures.layers?.(start)
  return {
    ...first,
    datasetCount: count,
    datasets,
    ...(start + pageSize < count ? { nextDataset: start + pageSize } : {}),
    ...(layers ? { layers } : {}),
  }
}
