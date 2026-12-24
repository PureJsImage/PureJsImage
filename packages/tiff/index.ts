import type { FileInput } from '../shared/format-file.ts'
import { open, type TiffImagesOptions, type TiffOptions, toImages } from './open.ts'

export type {
  FileInput,
  Picture,
  TiffFile,
  TiffImage,
  TiffImageOptions,
  TiffImagesOptions,
  TiffOptions,
  TiffValueOptions,
  TiffValues,
} from './open.ts'

/** Open a TIFF. Call `close()` when you are done. */
export const openTiff = (input: FileInput, options?: TiffOptions) => open(input, options)

/** Convert the images one after another, so that only one picture is in memory. */
export const tiffToImages = (input: FileInput, options?: TiffImagesOptions) =>
  toImages(input, options)
