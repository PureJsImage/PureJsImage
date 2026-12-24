import type { FileInput } from '../shared/format-file.ts'
import { type DicomImagesOptions, type DicomOptions, open, toImages } from './open.ts'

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

/** Open a DICOM file. Call `close()` when you are done. */
export const openDicom = (input: FileInput, options?: DicomOptions) => open(input, options)

/** Convert the frames one after another, so that only one picture is in memory. */
export const dicomToImages = (input: FileInput, options?: DicomImagesOptions) =>
  toImages(input, options)
