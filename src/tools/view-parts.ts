import * as blocksChoice from '../blocks/choice.ts'
import * as blocksColorPlanes from '../blocks/color-planes.ts'
import * as blocksDescribed from '../blocks/described.ts'
import * as blocksEveryPlane from '../blocks/every-plane.ts'
import * as blocksGrayPhoto from '../blocks/gray-photo.ts'
import * as blocksNativeSource from '../blocks/native-source.ts'
import * as blocksPhotoSource from '../blocks/photo-source.ts'
import * as blocksPieces from '../blocks/pieces.ts'
import * as blocksSmallerPhoto from '../blocks/smaller-photo.ts'
import * as blocksTurnPhoto from '../blocks/turn-photo.ts'
import * as browserTemporaryStore from '../browser-temporary-store.ts'
import * as codecsJpegCodecEncoder from '../codecs/jpeg-codec-encoder.ts'
import * as codecsJpegDecode from '../codecs/jpeg-decode.ts'
import * as codecsJpegLosslessPlan from '../codecs/jpeg-lossless-plan.ts'
import * as codecsJpegLosslessTransform from '../codecs/jpeg-lossless-transform.ts'
import * as codecsPngAnimation from '../codecs/png-animation.ts'
import * as codecsPngAnimationEncode from '../codecs/png-animation-encode.ts'
import * as codecsPngDecode from '../codecs/png-decode.ts'
import * as codecsPngEncode from '../codecs/png-encode.ts'
import * as codecsPngMetadata from '../codecs/png-metadata.ts'
import * as compressionDeflate from '../compression/deflate.ts'
import * as convertChoice from '../convert/choice.ts'
import * as convertChoiceError from '../convert/choice-error.ts'
import * as executor from '../executor.ts'
import * as inspectDescribeDataset from '../inspect/describe-dataset.ts'
import * as inspectPlanes from '../inspect/planes.ts'
import * as inspectProjection from '../inspect/projection.ts'
import * as jpegxlWorker from '../jpegxl-worker.ts'
import * as netcdfCf from '../netcdf/cf.ts'
import * as scientificReadersTiffBridge from '../scientific/readers/tiff-bridge.ts'
import * as sourcesHttpRange from '../sources/http-range.ts'

/** What `createOpenView` loads when it needs it. An app in one file has nowhere to load it from. */
export const viewParts: readonly object[] = [
  blocksChoice,
  blocksColorPlanes,
  blocksDescribed,
  blocksEveryPlane,
  blocksGrayPhoto,
  blocksNativeSource,
  blocksPhotoSource,
  blocksPieces,
  blocksSmallerPhoto,
  blocksTurnPhoto,
  browserTemporaryStore,
  codecsJpegCodecEncoder,
  codecsJpegDecode,
  codecsJpegLosslessPlan,
  codecsJpegLosslessTransform,
  codecsPngAnimationEncode,
  codecsPngAnimation,
  codecsPngDecode,
  codecsPngEncode,
  codecsPngMetadata,
  compressionDeflate,
  convertChoiceError,
  convertChoice,
  executor,
  inspectDescribeDataset,
  inspectPlanes,
  inspectProjection,
  jpegxlWorker,
  netcdfCf,
  scientificReadersTiffBridge,
  sourcesHttpRange,
]
