import * as blocksChoice from '../blocks/choice.ts'
import * as blocksColorPlanes from '../blocks/color-planes.ts'
import * as blocksComponentKernel from '../blocks/component/kernel.ts'
import * as blocksCustomKernel from '../blocks/custom/kernel.ts'
import * as blocksDescribed from '../blocks/described.ts'
import * as blocksEveryPlane from '../blocks/every-plane.ts'
import * as blocksGrayPhoto from '../blocks/gray-photo.ts'
import * as blocksNativeSource from '../blocks/native-source.ts'
import * as blocksPhotoSource from '../blocks/photo-source.ts'
import * as blocksPieces from '../blocks/pieces.ts'
import * as blocksPlan from '../blocks/plan.ts'
import * as blocksResizeKernel from '../blocks/resize/kernel.ts'
import * as blocksResultsFile from '../blocks/results/file.ts'
import * as blocksResultsLook from '../blocks/results/look.ts'
import * as blocksResultsLookOptions from '../blocks/results/look-options.ts'
import * as blocksResultsLookProgram from '../blocks/results/look-program.ts'
import * as blocksResultsModel from '../blocks/results/model.ts'
import * as blocksResultsOnce from '../blocks/results/once.ts'
import * as blocksResultsPicture from '../blocks/results/picture.ts'
import * as blocksResultsPixels from '../blocks/results/pixels.ts'
import * as blocksResultsSamples from '../blocks/results/samples.ts'
import * as blocksResultsTableFile from '../blocks/results/table-file.ts'
import * as blocksSmallerPhoto from '../blocks/smaller-photo.ts'
import * as blocksTable from '../blocks/table.ts'
import * as blocksTurnPhoto from '../blocks/turn-photo.ts'
import * as browserTemporaryStore from '../browser-temporary-store.ts'
import * as codecsPngAnimation from '../codecs/png-animation.ts'
import * as codecsPngAnimationEncode from '../codecs/png-animation-encode.ts'
import * as codecsPngDecode from '../codecs/png-decode.ts'
import * as codecsPngEncode from '../codecs/png-encode.ts'
import * as codecsPngMetadata from '../codecs/png-metadata.ts'
import * as compressionDeflate from '../compression/deflate.ts'
import * as convertChoice from '../convert/choice.ts'
import * as convertChoiceError from '../convert/choice-error.ts'
import * as convertData from '../convert/data.ts'
import * as convertPhoto from '../convert/photo.ts'
import * as convertSize from '../convert/size.ts'
import * as executor from '../executor.ts'
import * as explain from '../explain.ts'
import * as inspectDescribeDataset from '../inspect/describe-dataset.ts'
import * as inspectInspect from '../inspect/inspect.ts'
import * as inspectPlanes from '../inspect/planes.ts'
import * as inspectProjection from '../inspect/projection.ts'
import * as inspectSource from '../inspect/source.ts'
import * as jpegxlWorker from '../jpegxl-worker.ts'
import * as netcdfCf from '../netcdf/cf.ts'
import * as scientificFormatsFlirFff from '../scientific/formats/flir-fff.ts'
import * as scientificPalettes from '../scientific/palettes.ts'
import * as scientificReadersTiffBridge from '../scientific/readers/tiff-bridge.ts'
import * as sourcesHttpRange from '../sources/http-range.ts'
import * as variants from '../variants.ts'
import * as writersCog from '../writers/cog.ts'
import * as writersEntries from '../writers/entries.ts'
import * as writersNpy from '../writers/npy.ts'
import * as writersOmeTiff from '../writers/ome-tiff.ts'
import * as writersOmeZarr from '../writers/ome-zarr.ts'
import * as writersTiff from '../writers/tiff.ts'

/** What `createConvert` loads when it needs it. An app in one file has nowhere to load it from. */
export const convertParts: readonly object[] = [
  blocksChoice,
  blocksColorPlanes,
  blocksComponentKernel,
  blocksCustomKernel,
  blocksDescribed,
  blocksEveryPlane,
  blocksGrayPhoto,
  blocksNativeSource,
  blocksPhotoSource,
  blocksPieces,
  blocksPlan,
  blocksResizeKernel,
  blocksResultsFile,
  blocksResultsLookOptions,
  blocksResultsLookProgram,
  blocksResultsLook,
  blocksResultsModel,
  blocksResultsOnce,
  blocksResultsPicture,
  blocksResultsPixels,
  blocksResultsSamples,
  blocksResultsTableFile,
  blocksSmallerPhoto,
  blocksTable,
  blocksTurnPhoto,
  browserTemporaryStore,
  codecsPngAnimationEncode,
  codecsPngAnimation,
  codecsPngDecode,
  codecsPngEncode,
  codecsPngMetadata,
  compressionDeflate,
  convertChoiceError,
  convertChoice,
  convertData,
  convertPhoto,
  convertSize,
  executor,
  explain,
  inspectDescribeDataset,
  inspectInspect,
  inspectPlanes,
  inspectProjection,
  inspectSource,
  jpegxlWorker,
  netcdfCf,
  scientificFormatsFlirFff,
  scientificPalettes,
  scientificReadersTiffBridge,
  sourcesHttpRange,
  variants,
  writersCog,
  writersEntries,
  writersNpy,
  writersOmeTiff,
  writersOmeZarr,
  writersTiff,
]
