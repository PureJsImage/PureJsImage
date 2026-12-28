import * as browserTemporaryStore from '../browser-temporary-store.ts'
import * as compressionDeflate from '../compression/deflate.ts'
import * as executor from '../executor.ts'
import * as inspectDescribeDataset from '../inspect/describe-dataset.ts'
import * as inspectDisplayRange from '../inspect/display-range.ts'
import * as inspectFailure from '../inspect/failure.ts'
import * as inspectPlanes from '../inspect/planes.ts'
import * as inspectProjection from '../inspect/projection.ts'
import * as inspectSampling from '../inspect/sampling.ts'
import * as jpegxlWorker from '../jpegxl-worker.ts'
import * as locateSheet from '../locate/sheet.ts'
import * as cfProjection from '../netcdf/cf-projection.ts'
import * as spectralNotes from '../scientific/spectral-notes.ts'
import * as sourcesHttpRange from '../sources/http-range.ts'

/** What `createLocate` loads when it needs it. An app in one file has nowhere to load it from. */
export const locateParts: readonly object[] = [
  browserTemporaryStore,
  compressionDeflate,
  executor,
  inspectDescribeDataset,
  inspectFailure,
  spectralNotes,
  inspectDisplayRange,
  inspectPlanes,
  inspectProjection,
  inspectSampling,
  jpegxlWorker,
  locateSheet,
  cfProjection,
  sourcesHttpRange,
]
