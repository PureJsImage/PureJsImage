import { measurementAnswer } from '../analysis/measurements/answer.ts'
import type {
  MeasurementPlan,
  SpectralMeasurementSelection,
} from '../analysis/measurements/model.ts'
import { parseQuestion, type Question } from '../analysis/measurements/question.ts'
import type {
  MeasurementRequest,
  MeasurementRoi,
  MeasurementWindow,
  PeakRatioRequest,
} from '../analysis/measurements/request.ts'
import { type MeasurementInput, openMeasurement } from '../analysis/measurements/session.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { axisKey } from '../inspect/describe.ts'
import { withInput } from '../inspect/inspect.ts'
import { companionSet } from '../inspect/source.ts'
import type { ScientificCompanionResolver } from '../scientific/reader.ts'
import { spectralNote } from '../scientific/spectral-notes.ts'
import type { Point } from '../view/positions.ts'
import type { OpenedFile } from './host.ts'
import type { Found } from './samples.ts'
import type { CitedMeasurement, PictureChoice, PictureOptions } from './types.ts'

export interface Measured {
  readonly found: Found<CitedMeasurement>
  /** The plane that a reader sees: a channel of the first peak, or the red band. */
  readonly choice: PictureChoice
  readonly region: MeasurementRoi
  readonly notes: readonly string[]
}

const kinds: ReadonlyMap<string, MeasurementInput['kind']> = new Map([
  ['purejsimage/wdf', 'wdf'],
  ['purejsimage/bcf', 'bcf'],
  ['purejsimage/envi', 'envi'],
  ['purejsimage/geo/sentinel2', 'sentinel2'],
])

/** The reader of the file, and where it has the dataset of a request. */
async function datasetOf(
  { host, platform }: OpenedFile,
  { datasetId, ...request }: Question,
  signal: AbortSignal | undefined,
) {
  const { input, options } = await host.resolve(signal ? { signal } : {})
  const spectralAxis = 'spectralAxis' in request ? request.spectralAxis : undefined
  const known = await withInput(
    input,
    options,
    async ({ opened }) => {
      if (opened.kind !== 'native') return
      const { reader, datasets } = opened.document
      const index = datasets.findIndex(({ id }) => id === datasetId)
      const dataset = datasets[index]
      // A map of the earth has no spectral axis.
      const axes = dataset && !('diagnostics' in dataset) ? dataset.descriptor.axes : []
      const at = axes.findIndex(({ id }) => id === spectralAxis)
      const axis = axes[at]
      const note =
        dataset && !('diagnostics' in dataset)
          ? (selected: readonly number[]) => spectralNote(dataset.descriptor, selected)
          : undefined
      return { note, kind: kinds.get(reader.id), index, axis: axis ? axisKey(axis, at) : undefined }
    },
    await platform.formats.discover(),
  )
  if (!known?.kind)
    throw unsupportedOperation(
      'Peak ratios need a Raman, EDS or ENVI file, and NDVI needs a Sentinel-2 product.',
    )
  if (known.index < 0)
    throw invalidInput(`This file has no dataset ${JSON.stringify(datasetId.slice(0, 64))}.`)
  return {
    note: known.note,
    kind: known.kind,
    index: known.index,
    axis: known.axis,
    companions: options.companions,
  }
}

/** The readers of measurements ask for the exact name of each file beside the first one. */
export const byName = (files: ScientificCompanionResolver): ScientificCompanionResolver => ({
  async resolve(request, options) {
    const name = request.kind === 'role' ? request.relativeName : request.name
    return name ? files.resolve({ kind: 'relative-name', name }, options) : undefined
  },
})

/** The windows from their first to their last channel, so that any other edge is a change. */
export function exactWindows(
  request: PeakRatioRequest,
  {
    outputs,
    selectedIndices,
    centers,
  }: Pick<SpectralMeasurementSelection, 'outputs' | 'selectedIndices' | 'centers'>,
): PeakRatioRequest {
  const at = new Map(selectedIndices.map((index, i) => [index, centers[i] ?? Number.NaN]))
  function exact(name: string, asked: MeasurementWindow): MeasurementWindow {
    const inside = windowChannels(outputs, name).map((index) => at.get(index) ?? Number.NaN)
    return inside.length ? { from: Math.min(...inside), to: Math.max(...inside) } : asked
  }
  return {
    ...request,
    peakA: exact('sumA', request.peakA),
    backgroundA: exact('meanA', request.backgroundA),
    peakB: exact('sumB', request.peakB),
    backgroundB: exact('meanB', request.backgroundB),
  }
}

const windowChannels = (outputs: SpectralMeasurementSelection['outputs'], name: string) =>
  outputs.flatMap((one) => (one.kind === 'window' && one.name === name ? one.indices : []))

const exactRequest = ({ request, selection }: MeasurementPlan): MeasurementRequest =>
  request.operation === 'peak-ratio' && selection.kind === 'spectral'
    ? exactWindows(request, selection)
    : request

/** The channel in the middle of the first peak. */
function shownChannel({ request, selection }: MeasurementPlan) {
  if (request.operation !== 'peak-ratio' || selection.kind !== 'spectral') return
  const inside = windowChannels(selection.outputs, 'sumA')
  return inside[Math.floor(inside.length / 2)]
}

function onePosition(question: Question, { x, y }: Point): Question {
  const { roi } = question
  if (x < roi.x || y < roi.y || x >= roi.x + roi.width || y >= roi.y + roi.height)
    throw invalidInput(
      `The point ${x}, ${y} lies outside of "roi", which has ${roi.width} x ${roi.height} pixels at ${roi.x}, ${roi.y}.`,
    )
  return { ...question, roi: { x, y, width: 1, height: 1 } }
}

/** Plan and run a request as `run --request` does, with the hashes of all files that it reads. */
export async function measureRequest(
  file: OpenedFile,
  asked: unknown,
  point: Point | undefined,
  { limits: given = {}, signal }: Pick<PictureOptions, 'limits' | 'signal'>,
): Promise<Measured> {
  const whole = parseQuestion(asked)
  const question = point ? onePosition(whole, point) : whole
  const { note, kind, index, axis, companions } = await datasetOf(file, question, signal)
  const { resolver } = companionSet(companions)
  const abort = signal ? { signal } : {}
  const {
    maxInputBytes: _i,
    maxPixels: _p,
    maxDecodedBytes: _d,
    maxPageSteps: _s,
    ...limits
  } = given
  const { source, name } = file
  const session = await openMeasurement(
    {
      kind,
      source,
      ...(name === undefined ? {} : { primaryName: name }),
      companions: byName(resolver),
    },
    { limits, ...abort },
  )
  try {
    const result = await session.run(await session.plan(question, abort), abort)
    const { job, project } = result
    const { answer } = measurementAnswer(result, false)
    const warning =
      job.selection.kind === 'spectral' ? note?.(job.selection.selectedIndices) : undefined
    const channel = shownChannel(job)
    const ndvi = job.request.operation === 'ndvi'
    const { valid, invalid: missing, mean, unit } = answer
    const [resources = []] = project.sourceReferences.map(({ identity }) =>
      identity.kind === 'scientific-dataset' ? identity.resources : [],
    )
    // The first file has its hash in the citation already.
    const files = resources.flatMap(({ id, identity }) =>
      id !== 'primary' && id !== 'header' && identity.kind === 'content'
        ? [{ id, bytes: identity.size, sha256: identity.digest }]
        : [],
    )
    return {
      found:
        mean === null
          ? {
              why: 'No position has a value here. Samples are missing, or the lower part of the ratio is 0.',
            }
          : {
              value: {
                kind: job.request.operation,
                value: mean,
                ...(unit ? { unit } : {}),
                samples: { valid, missing },
                request: exactRequest(job),
                ...(files.length ? { files } : {}),
              },
            },
      choice: {
        dataset: index,
        ...(axis !== undefined && channel !== undefined ? { at: { [axis]: channel } } : {}),
      },
      region: job.request.roi,
      notes: [
        ...(warning ? [warning] : []),
        ndvi
          ? 'The picture shows the red band B04 and not the NDVI.'
          : 'The picture shows one channel of the first peak and not the ratio.',
      ],
    }
  } finally {
    await session.close()
  }
}
