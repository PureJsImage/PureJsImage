import { FileSource } from 'purejsimage'
import type { dicomToImages as imagesHere, openDicom as openHere } from './index.ts'
import { open, toImages } from './open.ts'

export type {
  DicomFile,
  DicomFrame,
  DicomImageOptions,
  DicomImagesOptions,
  DicomOptions,
  DicomTags,
  DicomValueOptions,
  DicomValues,
  DicomWindow,
  FileInput,
  Picture,
} from './open.ts'

const path = (path: string) => FileSource.open(path)

export const openDicom: typeof openHere = (input, options) => open(input, options, path)
export const dicomToImages: typeof imagesHere = (input, options) => toImages(input, options, path)
