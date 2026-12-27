import * as browserTemporaryStore from '../browser-temporary-store.ts'
import * as compressionDeflate from '../compression/deflate.ts'
import * as inspectAddress from '../inspect/address.ts'
import * as inspectComponent from '../inspect/component.ts'
import * as inspectDescribeDataset from '../inspect/describe-dataset.ts'
import * as inspectFailure from '../inspect/failure.ts'
import * as inspectPictures from '../inspect/pictures.ts'
import * as inspectPlanes from '../inspect/planes.ts'
import * as inspectProjection from '../inspect/projection.ts'
import * as inspectSelection from '../inspect/selection.ts'
import * as jpegxlWorker from '../jpegxl-worker.ts'
import * as cfProjection from '../netcdf/cf-projection.ts'
import * as spectralNotes from '../scientific/spectral-notes.ts'
import * as sourcesHttpRange from '../sources/http-range.ts'

/** What `createInspect` loads when it needs it. An app in one file has nowhere to load it from. */
export const inspectParts: readonly object[] = [
  browserTemporaryStore,
  compressionDeflate,
  inspectAddress,
  inspectComponent,
  inspectDescribeDataset,
  inspectFailure,
  spectralNotes,
  inspectPictures,
  inspectPlanes,
  inspectProjection,
  inspectSelection,
  jpegxlWorker,
  cfProjection,
  sourcesHttpRange,
]
