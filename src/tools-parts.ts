import * as blurBlock from './blocks/blur/kernel.ts'
import * as calculateBlock from './blocks/calculate/kernel.ts'
import * as colorNotes from './blocks/color-notes.ts'
import * as colorPlanes from './blocks/color-planes.ts'
import * as compareBlock from './blocks/compare/kernel.ts'
import * as compareSheet from './blocks/compare/sheet.ts'
import * as componentBlock from './blocks/component/kernel.ts'
import * as customBlock from './blocks/custom/kernel.ts'
import * as described from './blocks/described.ts'
import * as despeckleBlock from './blocks/despeckle/kernel.ts'
import * as evenLightBlock from './blocks/evenLight/kernel.ts'
import * as everyPlane from './blocks/every-plane.ts'
import * as expectBlock from './blocks/expect/kernel.ts'
import * as fillHolesBlock from './blocks/fillHoles/kernel.ts'
import * as flipBlock from './blocks/flip/kernel.ts'
import * as grayBlock from './blocks/gray/kernel.ts'
import * as grayPhoto from './blocks/gray-photo.ts'
import * as keepBlock from './blocks/keep/kernel.ts'
import * as maskBlock from './blocks/mask/kernel.ts'
import * as matchBlock from './blocks/match/kernel.ts'
import * as matchColorBlock from './blocks/matchColor/kernel.ts'
import * as medianBlock from './blocks/median/kernel.ts'
import * as mergeKernel from './blocks/merge/kernel.ts'
import * as montageKernel from './blocks/montage/kernel.ts'
import * as morphologyBlock from './blocks/morphology/kernel.ts'
import * as nativeSource from './blocks/native-source.ts'
import * as objectsBlock from './blocks/objects/kernel.ts'
import * as outlineBlock from './blocks/outline/kernel.ts'
import * as overlayKernel from './blocks/overlay/kernel.ts'
import * as pageFactsBlock from './blocks/pageFacts/kernel.ts'
import * as photoSource from './blocks/photo-source.ts'
import * as pieces from './blocks/pieces.ts'
import * as plan from './blocks/plan.ts'
import * as projectBlock from './blocks/project/kernel.ts'
import * as rectifyBlock from './blocks/rectify/kernel.ts'
import * as regionBlock from './blocks/region/kernel.ts'
import * as removeBordersBlock from './blocks/removeBorders/kernel.ts'
import * as resizeBlock from './blocks/resize/kernel.ts'
import * as file from './blocks/results/file.ts'
import * as look from './blocks/results/look.ts'
import * as lookProgram from './blocks/results/look-program.ts'
import * as modelResult from './blocks/results/model.ts'
import * as once from './blocks/results/once.ts'
import * as picture from './blocks/results/picture.ts'
import * as pixels from './blocks/results/pixels.ts'
import * as samples from './blocks/results/samples.ts'
import * as tableFile from './blocks/results/table-file.ts'
import * as rotateBlock from './blocks/rotate/kernel.ts'
import * as scaleBarKernel from './blocks/scaleBar/kernel.ts'
import * as session from './blocks/session.ts'
import * as levels from './blocks/shared/levels.ts'
import * as sharpenBlock from './blocks/sharpen/kernel.ts'
import * as smallerPhoto from './blocks/smaller-photo.ts'
import * as splitBlock from './blocks/split/kernel.ts'
import * as statisticsBlock from './blocks/statistics/kernel.ts'
import * as straightenBlock from './blocks/straighten/kernel.ts'
import * as subtractBackgroundBlock from './blocks/subtractBackground/kernel.ts'
import * as textKernel from './blocks/text/kernel.ts'
import * as thresholdBlock from './blocks/threshold/kernel.ts'
import * as localThreshold from './blocks/threshold/local.ts'
import * as turnPhoto from './blocks/turn-photo.ts'
import * as browserTemporaryStore from './browser-temporary-store.ts'
import * as pngAnimation from './codecs/png-animation.ts'
import * as pngAnimationEncode from './codecs/png-animation-encode.ts'
import * as pngDecode from './codecs/png-decode.ts'
import * as pngEncode from './codecs/png-encode.ts'
import * as pngMetadata from './codecs/png-metadata.ts'
import * as deflate from './compression/deflate.ts'
import * as choice from './convert/choice.ts'
import * as data from './convert/single-data.ts'
import * as photo from './convert/single-photo.ts'
import * as storedPicture from './convert/stored-picture.ts'
import * as executor from './executor.ts'
import * as describeDataset from './inspect/describe-dataset.ts'
import * as drawnPage from './inspect/drawn-page.ts'
import * as inspect from './inspect/inspect.ts'
import * as projection from './inspect/projection.ts'
import * as jpegxlWorker from './jpegxl-worker.ts'
import * as cfProjection from './netcdf/cf-projection.ts'
import * as flirProbe from './scientific/formats/flir-probe.ts'
import * as palettes from './scientific/palettes.ts'
import * as sourceIdentity from './source-identity.ts'
import * as httpRange from './sources/http-range.ts'
import * as answers from './view/answers.ts'
import * as openFile from './view/open-file.ts'
import * as trace from './view/trace.ts'
import * as view from './view/view.ts'
import * as cog from './writers/cog.ts'
import * as entries from './writers/entries.ts'
import * as npy from './writers/npy.ts'
import * as omeTiff from './writers/ome-tiff.ts'
import * as omeZarr from './writers/ome-zarr.ts'
import * as tiff from './writers/tiff.ts'

/**
 * The parts that `openImage`, `run` and `convert` load when they need them. An app that is one file
 * has nowhere to load them from, so `createTools` imports them as usual. A test names a missing part.
 */
export const parts: readonly object[] = [
  drawnPage,
  storedPicture,
  blurBlock,
  calculateBlock,
  colorNotes,
  colorPlanes,
  compareBlock,
  compareSheet,
  componentBlock,
  customBlock,
  described,
  everyPlane,
  despeckleBlock,
  removeBordersBlock,
  evenLightBlock,
  pageFactsBlock,
  straightenBlock,
  expectBlock,
  fillHolesBlock,
  flipBlock,
  grayPhoto,
  grayBlock,
  keepBlock,
  maskBlock,
  matchBlock,
  matchColorBlock,
  medianBlock,
  mergeKernel,
  montageKernel,
  morphologyBlock,
  nativeSource,
  objectsBlock,
  outlineBlock,
  overlayKernel,
  photoSource,
  pieces,
  plan,
  projectBlock,
  rectifyBlock,
  regionBlock,
  resizeBlock,
  file,
  lookProgram,
  look,
  modelResult,
  once,
  picture,
  pixels,
  samples,
  tableFile,
  rotateBlock,
  scaleBarKernel,
  session,
  levels,
  sharpenBlock,
  smallerPhoto,
  splitBlock,
  statisticsBlock,
  subtractBackgroundBlock,
  textKernel,
  thresholdBlock,
  localThreshold,
  turnPhoto,
  browserTemporaryStore,
  pngAnimationEncode,
  pngAnimation,
  pngDecode,
  pngEncode,
  pngMetadata,
  deflate,
  choice,
  data,
  photo,
  executor,
  describeDataset,
  inspect,
  projection,
  jpegxlWorker,
  cfProjection,
  flirProbe,
  palettes,
  sourceIdentity,
  httpRange,
  answers,
  openFile,
  trace,
  view,
  cog,
  entries,
  npy,
  omeTiff,
  omeZarr,
  tiff,
]
