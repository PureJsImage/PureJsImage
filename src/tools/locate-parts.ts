import * as browserTemporaryStore from '../browser-temporary-store.ts'
import * as codecEntriesJpeg from '../codec-entries/jpeg.ts'
import * as codecEntriesPng from '../codec-entries/png.ts'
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
import * as executor from '../executor.ts'
import * as inspectDescribeDataset from '../inspect/describe-dataset.ts'
import * as inspectDisplayRange from '../inspect/display-range.ts'
import * as inspectPlanes from '../inspect/planes.ts'
import * as inspectProjection from '../inspect/projection.ts'
import * as inspectSampling from '../inspect/sampling.ts'
import * as jpegxlWorker from '../jpegxl-worker.ts'
import * as netcdfCf from '../netcdf/cf.ts'
import * as scientificReadersTiffBridge from '../scientific/readers/tiff-bridge.ts'
import * as scientificRender from '../scientific/render.ts'
import * as sourcesHttpRange from '../sources/http-range.ts'

/** What `createLocate` loads when it needs it. An app in one file has nowhere to load it from. */
export const locateParts: readonly object[] = [
  browserTemporaryStore,
  codecEntriesJpeg,
  codecEntriesPng,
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
  executor,
  inspectDescribeDataset,
  inspectDisplayRange,
  inspectPlanes,
  inspectProjection,
  inspectSampling,
  jpegxlWorker,
  netcdfCf,
  scientificReadersTiffBridge,
  scientificRender,
  sourcesHttpRange,
]
