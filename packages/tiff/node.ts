import { FileSource } from 'purejsimage'
import type { tiffToImages as imagesHere, openTiff as openHere } from './index.ts'
import { open, toImages } from './open.ts'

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

const path = (path: string) => FileSource.open(path)

export const openTiff: typeof openHere = (input, options) => open(input, options, path)
export const tiffToImages: typeof imagesHere = (input, options) => toImages(input, options, path)
