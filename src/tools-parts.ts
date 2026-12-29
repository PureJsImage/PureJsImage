import { connect as blur } from './blocks/blur/kernel.ts'
import { connect as calculate } from './blocks/calculate/kernel.ts'
import type { builtIn } from './blocks/check.ts'
import * as colorNotes from './blocks/color-notes.ts'
import * as colorPlanes from './blocks/color-planes.ts'
import { connect as compare } from './blocks/compare/kernel.ts'
import * as compareSheet from './blocks/compare/sheet.ts'
import { connect as component } from './blocks/component/kernel.ts'
import * as customBlock from './blocks/custom/kernel.ts'
import * as described from './blocks/described.ts'
import { connect as despeckle } from './blocks/despeckle/kernel.ts'
import * as drawnInput from './blocks/drawn-input.ts'
import { connect as evenLight } from './blocks/evenLight/kernel.ts'
import * as everyPlane from './blocks/every-plane.ts'
import { connect as expect } from './blocks/expect/kernel.ts'
import { connect as fillHoles } from './blocks/fillHoles/kernel.ts'
import { connect as flip } from './blocks/flip/kernel.ts'
import { connect as gray } from './blocks/gray/kernel.ts'
import * as grayPhoto from './blocks/gray-photo.ts'
import { connect as keep } from './blocks/keep/kernel.ts'
import type { LoadStep } from './blocks/kernels.ts'
import { connect as mask } from './blocks/mask/kernel.ts'
import { connect as match } from './blocks/match/kernel.ts'
import { connect as matchColor } from './blocks/matchColor/kernel.ts'
import { connect as median } from './blocks/median/kernel.ts'
import { connect as merge } from './blocks/merge/kernel.ts'
import { connect as montage } from './blocks/montage/kernel.ts'
import { connect as morphology } from './blocks/morphology/kernel.ts'
import * as nativeSource from './blocks/native-source.ts'
import { connect as objects } from './blocks/objects/kernel.ts'
import * as measure from './blocks/objects/measure.ts'
import { connect as outline } from './blocks/outline/kernel.ts'
import { connect as overlay } from './blocks/overlay/kernel.ts'
import { connect as pageFacts } from './blocks/pageFacts/kernel.ts'
import * as photoSource from './blocks/photo-source.ts'
import * as pieces from './blocks/pieces.ts'
import * as plan from './blocks/plan.ts'
import { connect as project } from './blocks/project/kernel.ts'
import { connect as rectify } from './blocks/rectify/kernel.ts'
import { connect as region } from './blocks/region/kernel.ts'
import { connect as removeBorders } from './blocks/removeBorders/kernel.ts'
import { connect as resize } from './blocks/resize/kernel.ts'
import * as file from './blocks/results/file.ts'
import * as look from './blocks/results/look.ts'
import * as lookProgram from './blocks/results/look-program.ts'
import * as modelResult from './blocks/results/model.ts'
import * as once from './blocks/results/once.ts'
import * as picture from './blocks/results/picture.ts'
import * as pixels from './blocks/results/pixels.ts'
import * as samples from './blocks/results/samples.ts'
import * as tableFile from './blocks/results/table-file.ts'
import { connect as rotate } from './blocks/rotate/kernel.ts'
import { connect as scaleBar } from './blocks/scaleBar/kernel.ts'
import * as session from './blocks/session.ts'
import * as levels from './blocks/shared/levels.ts'
import { connect as sharpen } from './blocks/sharpen/kernel.ts'
import * as smallerPhoto from './blocks/smaller-photo.ts'
import { connect as split } from './blocks/split/kernel.ts'
import { connect as statistics } from './blocks/statistics/kernel.ts'
import type { Connect } from './blocks/step.ts'
import { connect as straighten } from './blocks/straighten/kernel.ts'
import { connect as subtractBackground } from './blocks/subtractBackground/kernel.ts'
import { connect as text } from './blocks/text/kernel.ts'
import { connect as threshold } from './blocks/threshold/kernel.ts'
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
import * as convertPixels from './convert/pixels.ts'
import * as data from './convert/single-data.ts'
import * as photo from './convert/single-photo.ts'
import * as storedPicture from './convert/stored-picture.ts'
import { invalidInput } from './errors.ts'
import * as executor from './executor.ts'
import * as describeDataset from './inspect/describe-dataset.ts'
import * as drawnPage from './inspect/drawn-page.ts'
import * as inspectFailure from './inspect/failure.ts'
import * as inspect from './inspect/inspect.ts'
import * as projection from './inspect/projection.ts'
import * as jpegxlWorker from './jpegxl-worker.ts'
import * as cfProjection from './netcdf/cf-projection.ts'
import * as flirProbe from './scientific/formats/flir-probe.ts'
import * as palettes from './scientific/palettes.ts'
import * as spectralNotes from './scientific/spectral-notes.ts'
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
  drawnInput,
  drawnPage,
  storedPicture,
  convertPixels,
  colorNotes,
  colorPlanes,
  compareSheet,
  customBlock,
  described,
  everyPlane,
  grayPhoto,
  nativeSource,
  measure,
  photoSource,
  pieces,
  plan,
  file,
  lookProgram,
  look,
  modelResult,
  once,
  picture,
  pixels,
  samples,
  tableFile,
  session,
  levels,
  smallerPhoto,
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
  inspectFailure,
  spectralNotes,
  inspect,
  projection,
  jpegxlWorker,
  cfProjection,
  flirProbe,
  palettes,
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

// This app already includes every block, so it needs no second list of imports.
const kernels = {
  blur,
  calculate,
  compare,
  component,
  despeckle,
  evenLight,
  expect,
  fillHoles,
  flip,
  gray,
  keep,
  mask,
  match,
  matchColor,
  median,
  merge,
  montage,
  morphology,
  objects,
  outline,
  overlay,
  pageFacts,
  project,
  rectify,
  region,
  removeBorders,
  resize,
  rotate,
  scaleBar,
  sharpen,
  split,
  statistics,
  straighten,
  subtractBackground,
  text,
  threshold,
} satisfies Record<keyof typeof builtIn, Connect>
const steps = new Map(Object.entries(kernels))
export const loadStep: LoadStep = (block) => {
  const connect = steps.get(block)
  if (!connect) throw invalidInput(`There is no step "${block}".`)
  return Promise.resolve({ connect })
}
