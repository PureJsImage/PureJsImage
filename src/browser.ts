import { enableCompression } from './compression/portable.ts'

export type { AbortOptions } from './abort.ts'
export type {
  PixelAlphaSemantics,
  PixelColorFamily,
  PixelColorPrimaries,
  PixelColorProvenance,
  PixelColorSemantics,
  PixelIccSemantics,
  PixelMatrixCoefficients,
  PixelRange,
  PixelTransferFunction,
} from './color.ts'
export type { PictureAddress } from './picture.ts'

import type { ImageLibraryRegistration } from './accelerator.ts'

export type { CompositeBlend } from './blend.ts'

import { type BrowserPixelOptions, browserPixels } from './browser-pixels.ts'
import { browserPlatform } from './browser-platform.ts'
import {
  createImageLibraryForPlatform,
  type Image as RuntimeImage,
  type ImageLibrary as RuntimeImageLibrary,
} from './image-core.ts'
import type { ImageInput } from './source.ts'

export type {
  ImageAcceleratorKind,
  ImageCodecAccelerator,
  ImageLibraryConfiguration,
  ImageLibraryRegistration,
  ImageResizeAccelerator,
} from './accelerator.ts'
export type {
  BuiltInFormat,
  ChromaSubsampling,
  ColorProfile,
  DecodeDamage,
  DecodeRequest,
  DecoderCapabilities,
  DecoderExecutionDescription,
  DecoderOptions,
  EncodeRequest,
  ImageCodec,
  ImageDecoder,
  ImageEncoder,
  ImageMetadata,
  MetadataPreservationOptions,
  PreservedMetadata,
} from './codec.ts'
export { CodecRegistry } from './codec.ts'
export type { ImageErrorCode, ImageErrorDetails } from './errors.ts'
export { ImageError } from './errors.ts'
export type { ImageExecutionOptions, ImageOpenOptions } from './image-core.ts'
export type { ResizeBoxSession, ResizeFilterRequest, ResizeFilterSession } from './resize.ts'
export type Image = RuntimeImage<ImageInput, Uint8Array>
// CanvasImageSource includes HTMLCanvasElement only when the DOM library is available.
type BrowserCanvas = Extract<CanvasImageSource, { getContext: unknown }>

export interface ImageLibrary extends RuntimeImageLibrary<ImageInput, Uint8Array> {
  fromImageData(input: ImageData, options?: BrowserPixelOptions): Image
  fromCanvas(input: BrowserCanvas, options?: Omit<BrowserPixelOptions, 'ownership'>): Image
}
export type { BrowserPixelOptions } from './browser-pixels.ts'
export { BufferPool } from './buffer-pool.ts'
export type {
  Change,
  ChangeCode,
  ConvertFacts,
  ConvertInput,
  ConvertOptions,
  ConvertPixels,
  ConvertPlan,
  ConvertRecipe,
  ConvertResult,
} from './convert/public.ts'
export type { Inspection, InspectionOptions } from './inspect/types.ts'
export type { ImageLimitOptions, ImageLimits } from './limits.ts'
export { defaultImageLimits } from './limits.ts'
export type {
  AlphaRemoval,
  AvifEncodeOptions,
  Background,
  BlurOptions,
  BmpEncodeOptions,
  CompositeGravity,
  CompositeOptions,
  ConvertiblePixelFormat,
  ConvertPixelFormatOptions,
  CropOptions,
  GifEncodeOptions,
  HdrEncodeOptions,
  IcoEncodeOptions,
  JpegEncodeOptions,
  JpegXlEncodeOptions,
  LutOptions,
  LutPixelFormat,
  ModulateOptions,
  NetpbmEncodeOptions,
  PamEncodeOptions,
  PbmEncodeOptions,
  PfmEncodeOptions,
  PgmEncodeOptions,
  PixelConversionRange,
  PngEncodeOptions,
  PpmEncodeOptions,
  QoiEncodeOptions,
  ResizeFit,
  ResizeKernel,
  ResizeOptions,
  ResizePosition,
  RotateOptions,
  SharpenOptions,
  TextFont,
  TextOptions,
  TgaEncodeOptions,
  TiffEncodeOptions,
  WebpEncodeOptions,
  WindowOptions,
} from './pipeline.ts'
export type {
  PixelBlock,
  PixelFormat,
  PixelSampleDisplayRange,
  PixelStorageDescriptor,
} from './pixel.ts'
export { pixelBytesPerPixel, pixelStorage } from './pixel.ts'
export type { ImageSink } from './sink.ts'
export { Uint8ArraySink } from './sink.ts'
export type { ImageInput, ImageSource, ImageSourceReadOptions } from './source.ts'
export { BlobSource, MemorySource } from './source.ts'

enableCompression()

export const createImageLibrary = (registration: ImageLibraryRegistration): ImageLibrary => {
  const library = createImageLibraryForPlatform(registration, browserPlatform)
  return Object.freeze({ ...library, ...browserPixels(library) })
}

export type { PixelsResult } from './blocks/chain.ts'
export { openImage, run, runMany } from './blocks/open-browser.ts'
export {
  convert,
  convertMany,
  explainConvert,
  findCopies,
  inspect,
  locate,
  openView,
} from './browser-functions.ts'
export type { Options as CopiesOptions } from './copies/browser.ts'
export type { CopyReport } from './copies/types.ts'
export type {
  CreateImageOptions,
  ImageChannel,
  ImageFileOptions,
  ImageOutputInfo,
  ImageOverlay,
  ImageWriteInfo,
  ImageWriteOptions,
  RawOutputOptions,
} from './image-core.ts'
export type { Location as LocatedPicture, Result as LocateResult } from './locate/match.ts'
export type { RawData, RawInputOptions } from './raw-input.ts'
export type { RawPixels } from './raw-output.ts'
export type {
  OpenView,
  OpenViewOptions,
  TilesOptions,
  ViewPicture,
  ViewTiles,
} from './view/open-view.ts'
export type { FilePosition, PositionFormula } from './view/positions.ts'
