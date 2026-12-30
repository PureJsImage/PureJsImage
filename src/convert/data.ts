import type { AbortOptions } from '../abort.ts'
import {
  type Chain,
  type ChainState,
  chainState,
  customBlocks,
  programOf,
} from '../blocks/chain.ts'
import { blocks, checkProgram, type ProgramStep } from '../blocks/check.ts'
import { OpenChoiceError } from '../blocks/choice.ts'
import {
  northMessage,
  pictureChanges,
  picturePosition,
  pictureUnits,
} from '../blocks/results/changes.ts'
import { Picture } from '../blocks/results/picture.ts'
import { mimeTypeOf, sampleLosses, turnSamples } from '../blocks/results/samples.ts'
import { type Answer, type RunInput, runTogether, type Wanted } from '../blocks/session.ts'
import { planeChoice, type SourceOptions, usesCodec } from '../blocks/source.ts'
import type { Step } from '../blocks/step.ts'
import type { ImageCodec } from '../codec.ts'
import { asPicture, sourceFacts } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import { axisKey } from '../inspect/describe.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { photoGeometry } from '../inspect/geometry.ts'
import type { Session } from '../inspect/inspect.ts'
import { imageLimits } from '../inspect/limits.ts'
import { selectedDataset, selectPlane } from '../inspect/selection.ts'
import { normalizeOperationJsonObject, type OperationJsonObject } from '../json-value.ts'
import type { Change, OutputOptions } from '../programs/types.ts'
import {
  type NormalizedScientificDatasetDescriptor as Descriptor,
  resolveScientificAxisAtResolutionLevel,
} from '../scientific/dataset.ts'
import { sampleDisplay } from '../scientific/sample-display.ts'
import type { ImageSink } from '../sink.ts'
import type { EntrySink } from '../writers/entries.ts'
import { isFloat, sampleBytes } from '../writers/tiles.ts'
import {
  backgroundOf,
  encodingFor,
  encodings,
  mimeTypes,
  renderPicture,
  writeWithinLimit,
} from './encode.ts'
import { heldMetadata } from './metadata.ts'
import {
  byteLimit,
  type ConvertRecipe,
  fileSink,
  isGray,
  isPictureFormat,
  openFields,
  outputOf,
  pick,
  toProgram,
} from './recipe.ts'
import {
  change,
  count,
  dimensions,
  extraPictures,
  formatName,
  framesChange,
  limitChanges,
  metadataChanges,
  outputLine,
  turnedChange,
} from './report.ts'
import { precisionLoss } from './rows.ts'
import { type Box, type OutputSize, outputSize } from './size.ts'
import type { ConvertFacts, ConvertPlan } from './types.ts'
import type { PreparedUpload, UploadOptions } from './upload.ts'

/** Work for the engine: measured values, large slides, chains and formats that keep values. */
export interface DataRequest extends AbortOptions, UploadOptions {
  /** An open file, closed again after the call, or a chain that opens its own. */
  readonly from: { readonly session: Session } | { readonly chain: Chain }
  /** Checked, with every choice made: `dataset`, `axes`, `at`, `channel`, `frame`, `component`. */
  readonly recipe: ConvertRecipe
  /** `stored` for colors, palettes and gray up to 8 bits. `range` for everything else. */
  readonly show: 'stored' | 'range'
  /** What the choice of an image leaves out. Put these before the changes of the engine. */
  readonly changes: readonly Change[]
  /** What the choice of an image decided. */
  readonly note?: string
  readonly platform: FormatPlatform
  readonly codecs: readonly ImageCodec[]
  /** Write the file here and return no bytes. */
  readonly sink?: ImageSink | EntrySink
}

type Output = ConvertFacts & { readonly bytes?: Uint8Array }

interface Level extends Box {
  readonly level: number
}

/** What the headers say about the image that a recipe names. */
interface Place {
  readonly open: SourceOptions
  /** All pixels, when the image is known before it is opened. */
  readonly full?: Box
  /** How many planes go into the output, when it is a stack. */
  readonly planes?: number
  /** A smaller copy in the file that has enough pixels for the output. */
  readonly level?: Level
  /** What becomes black and white when the recipe does not say it. Not for colors. */
  readonly range?: OutputOptions['range']
  /** The file stores numbers that stand for values, so the output shows measured values. */
  readonly measured?: true
  readonly changes: readonly Change[]
  /** How the report names the file. */
  readonly from: string
}

/** The smallest stored copy that is at least as large as the output. */
function smallestLevel(
  descriptor: Descriptor,
  axes: readonly [string, string],
  recipe: ConvertRecipe,
): Level | undefined {
  const lengths = (level: number) =>
    descriptor.axes.map(({ id }) => ({
      id,
      length: resolveScientificAxisAtResolutionLevel(descriptor, id, level).length,
    }))
  const sizeAt = (level: number): Level => {
    const [width = 1, height = 1] = axes.map(
      (id) => lengths(level).find((axis) => axis.id === id)?.length ?? 1,
    )
    return { level, width, height }
  }
  const full = sizeAt(0)
  const part = recipe.region ?? full
  const size = outputSize(part, recipe, backgroundOf(recipe))
  if (!size.resize) return
  const across = part.width / size.width
  const down = part.height / size.height
  // `cover` uses all of one side and `contain` leaves a border, so both sides shrink alike.
  const { fit } = size.recipe
  const same =
    fit === 'cover' ? Math.min(across, down) : fit === 'contain' ? Math.max(across, down) : 0
  const near = 1 + 1e-9
  const others = lengths(0).filter(({ id }) => !axes.includes(id))
  let best: Level | undefined
  for (const { level } of descriptor.levels) {
    const { width, height } = sizeAt(level)
    if (
      level === 0 ||
      full.width / width > (same || across) * near ||
      full.height / height > (same || down) * near ||
      (best && best.width * best.height <= width * height)
    )
      continue
    // Planes keep their numbers only when no other axis is shorter.
    const kept = lengths(level)
    if (others.some(({ id, length }) => kept.find((axis) => axis.id === id)?.length !== length))
      continue
    best = { level, width, height }
  }
  return best
}

const noColors = () =>
  invalidInput(
    'This image has no colors, so leave out "kind". To read an axis as colors, set its position in "at" to "all".',
  )

async function placeIn(session: Session, request: DataRequest): Promise<Place> {
  const { recipe, show, signal } = request
  const { dataset, at, kind, stored, frame, component } = recipe
  const { opened, inspection } = session
  // As a photo, gray with opacity has four channels. The reader gives the two that are stored.
  const two =
    opened.kind === 'image' &&
    opened.native !== undefined &&
    opened.metadata.hasAlpha &&
    isGray(opened.metadata) &&
    recipe.format !== undefined &&
    !isPictureFormat(recipe.format)
  const open = {
    ...pick(recipe, openFields),
    ...(dataset === undefined &&
      opened.kind === 'native' &&
      asPicture in opened.document && { dataset: 0 }),
    ...(two && !at && { at: {} }),
    ...(component !== undefined && { component }),
  }
  const abort = signal ? { signal } : {}
  const { select, all } = planeChoice(open)
  const photo = usesCodec(session, select)
  if (photo) {
    const { codec, source, metadata, native } = photo
    if (kind && isGray(metadata)) throw noColors()
    const missing = await metadata.notDrawn?.()
    const limits = imageLimits(inspection.limits, codec)
    const page =
      frame && codec[sourceFacts]?.frameGeometry
        ? await codec.metadata(source, limits, { frame, ...abort })
        : metadata
    const { orientation } = page
    const { width, height } = photoGeometry(page)
    // The pages of a TIFF are planes of its reader, which counts them.
    const frames = native ? 1 : (metadata.frames ?? 1)
    const gray = isGray(metadata) || component !== undefined
    return {
      open,
      ...(gray && show === 'range' ? { range: 'auto' } : {}),
      full: { width, height },
      changes: [
        ...(orientation !== undefined && orientation > 1 ? [turnedChange(orientation)] : []),
        ...(frames > 1 ? [framesChange(frames, frame ?? 0)] : []),
        ...extraPictures(metadata),
        ...(missing ? [change('PARTS_NOT_DRAWN', missing)] : []),
        ...metadataChanges(await heldMetadata(codec, source, limits, frame ?? 0, signal)),
      ],
      from: codec[sourceFacts]?.name ?? formatName(metadata.format),
    }
  }
  const image = await selectedDataset(session, { ...select, ...abort })
  const { region: _region, ...plane } = select
  const { request: read } = selectPlane(session, image, { ...plane, at: select.at ?? {} })
  const { descriptor } = image
  const { width, height, displayAxes } = read
  const level = smallestLevel(descriptor, displayAxes, recipe)
  const id = opened.kind === 'native' ? opened.document.datasets[dataset ?? 0]?.id : undefined
  const orientation =
    opened.kind === 'native'
      ? opened.orientations?.get(id ?? '')
      : opened.metadata.orientation === 1
        ? undefined
        : opened.metadata.orientation
  const [first] = descriptor.components
  const display = sampleDisplay.get(descriptor)
  const table = display?.colorTable && !stored && !all.length
  if (kind && !all.length && !table && first?.kind !== 'red') throw noColors()
  // A range, a palette or a component is about the positions in a color table.
  const numbers = component !== undefined || recipe.range || recipe.palette
  const asColors = table && !kind && !numbers
  const color = asColors || (first?.kind === 'red' && component === undefined) || kind === 'color'
  const gray = !color && descriptor.sampleType === 'uint8'
  const window = !color && display?.window?.(read.fixedIndices)
  const measured =
    !!window || (!stored && descriptor.components.some(({ conversion }) => conversion))
  return {
    open: {
      ...open,
      ...(asColors ? { kind: 'color' } : {}),
      ...(level ? { level: level.level } : {}),
    },
    full: { width, height },
    ...(all.length && !kind
      ? {
          planes: descriptor.axes.reduce(
            (count, axis, i) => count * (all.includes(axisKey(axis, i)) ? axis.length : 1),
            1,
          ),
        }
      : {}),
    ...(level ? { level } : {}),
    ...(measured ? { measured } : {}),
    // Without a range, the engine takes the window of the file.
    ...(window
      ? {}
      : (show === 'range' || measured) &&
          !color &&
          !(component === undefined && descriptor.components.at(-1)?.associatedAlpha)
        ? { range: 'auto' }
        : gray
          ? { range: [0, 255] }
          : {}),
    changes: [
      ...(orientation === undefined ? [] : [turnedChange(orientation)]),
      ...(level
        ? [
            change(
              'LEVEL_USED',
              `Made from the smaller copy of ${dimensions(level)} pixels that the file holds, not from all ${dimensions({ width, height })}.`,
            ),
          ]
        : []),
    ],
    from: formatName(inspection.format ?? 'an unknown format'),
  }
}

/** The last step of a conversion. The size depends on the image that arrives. */
class Fit {
  /** The image before it, and what became of it. */
  input: Step | undefined
  resized: Step | undefined
  size: OutputSize | undefined
  resize: OperationJsonObject | undefined
  readonly step: ProgramStep

  /** `full` is the size of the region before a smaller copy of it was read. */
  constructor(recipe: ConvertRecipe, full?: Box) {
    const background = recipe.fit === 'contain' ? recipe.background : undefined
    const definition = blocks.get('resize')
    if (!definition) throw invalidInput('There is no block "resize"')
    // Outputs with the same values share this step, so they hold everything that it uses.
    const values = pick(recipe, ['width', 'height', 'maxPixels', 'fit'])
    this.step = {
      block: 'resize',
      values: background ? { ...values, background } : values,
      definition: {
        ...definition,
        load: async (load) => ({
          connect: async (input, _values, context) => {
            const size = outputSize(full ?? input.image, recipe, backgroundOf(recipe))
            const { fit = 'inside' } = size.recipe
            this.input = input
            this.size = size
            if (!size.resize) return input
            // The sides of a smaller copy are rounded, so its output gets the size of the original.
            const exact = full && fit === 'inside'
            const values = {
              ...(exact ? { width: size.width, height: size.height, fit: 'fill' } : size.recipe),
              ...(background && { background }),
            }
            this.resize = values
            const { connect } = await load('resize')
            this.resized = await connect(input, { ...values }, context)
            return this.resized
          },
        }),
      },
    }
  }
}

/** One conversion that is ready to run. */
interface Job {
  readonly upload?: PreparedUpload | undefined
  readonly request: DataRequest
  readonly place: Place
  readonly fit: Fit
  readonly wanted: Wanted
}

function stateOf(chain: Chain): ChainState {
  const state = chainState(chain)
  if (!state) throw invalidInput('Pass a file, or a chain that starts with openImage().')
  return state
}

async function jobOf(
  request: DataRequest,
  share?: (place: Place, fit: Fit, recipe: ConvertRecipe) => Fit,
): Promise<Job> {
  const { from, recipe, sink, codecs, signal } = request
  const chain = 'chain' in from ? stateOf(from.chain) : undefined
  const steps = chain ? checkProgram(chain.steps, customBlocks(chain.blocks)) : []
  const place =
    'session' in from
      ? await placeIn(from.session, request)
      : { open: {}, changes: [], from: 'a chain' }
  const { level, full } = place
  const own = new Fit(recipe, level && (recipe.region ?? full))
  const fit = share ? share(place, own, recipe) : own
  const { format, accept } = recipe
  const pictures = !format || isPictureFormat(format)
  const {
    range = pictures ? place.range : undefined,
    palette,
    background,
    ...writing
  } = outputOf(recipe)
  const look = {
    ...(range ? { range } : {}),
    ...(palette ? { palette } : {}),
    ...(background ? { background } : {}),
  }
  // A limit or an open format needs the finished pixels, and may need them more than once.
  const kept = pictures && (!format || byteLimit(recipe) < Number.POSITIVE_INFINITY)
  const deep = format === 'png' || (accept?.length === 1 && accept[0] === 'png')
  const encoding = format && isPictureFormat(format) ? encodingFor(format, recipe) : {}
  return {
    ...(request.prepareUpload && { upload: await request.prepareUpload({ request }) }),
    request,
    place,
    fit,
    wanted: {
      steps: [...steps, fit.step],
      ...('session' in from ? { open: place.open } : {}),
      ...(chain?.inputs ? { inputs: chain.inputs } : {}),
      want: kept
        ? { kind: 'picture', ...look, deep }
        : { kind: 'file', ...writing, ...encoding, ...look, codecs, ...(sink ? { sink } : {}) },
      ...(signal ? { signal } : {}),
    },
  }
}

/** Run some conversions of one input together. */
async function runJobs(jobs: readonly Job[], dry = false) {
  const [first] = jobs
  if (!first) throw invalidInput('There is nothing to convert')
  const { from, platform, signal } = first.request
  const input: RunInput =
    'session' in from
      ? {
          select: {},
          session: from.session,
          resolve: () => Promise.reject(invalidInput('This file is open already')),
          platform: async () => platform,
        }
      : (await stateOf(from.chain).host()).input
  const wanted = jobs.map((job) => job.wanted)
  const options = { dry, ...(signal ? { signal } : {}) }
  const { answers, cost } = await runTogether(input, wanted, options).catch((error) => {
    // A chain suggests a program with its own steps.
    throw 'chain' in from && error instanceof OpenChoiceError
      ? error.within(from.chain.toJSON())
      : error
  })
  for (const answer of answers) if (answer?.status === 'rejected') throw answer.reason
  return {
    answers: answers.flatMap((answer) => (answer.status === 'fulfilled' ? [answer.value] : [])),
    cost,
  }
}

const kindOf = ({ request, place, fit }: Job) =>
  (request.show === 'stored' && !place.measured) || fit.input?.image.kind === 'color'
    ? 'color'
    : 'values'

/** The recipe and the program that give this output again. */
function saved(
  { request, place, fit }: Job,
  size: OutputSize['recipe'],
  output: OutputOptions,
  steps?: readonly OperationJsonObject[],
) {
  const { choose, accept, width, height, maxPixels, fit: _fit, ...rest } = request.recipe
  const chosen = {
    version: 1 as const,
    ...rest,
    ...(accept && !output.format ? { accept } : {}),
    ...size,
    ...output,
  }
  // The selected encoder may have no quality setting.
  if (chosen.lossless || chosen.format === 'png' || chosen.format === 'gif') delete chosen.quality
  const recipe: ConvertRecipe = chosen
  if (recipe.background === 'transparent') return { recipe }
  const { from } = request
  const resize = fit.resize ? [{ resize: fit.resize }] : []
  const { outputs, open: selection } = toProgram(recipe)
  const component =
    recipe.component === undefined ? [] : [{ component: { index: recipe.component } }]
  const { open } = 'chain' in from ? stateOf(from.chain) : { open: {} }
  const { level, at } = place.open
  const program = programOf(
    normalizeOperationJsonObject({
      ...open,
      ...selection,
      ...(at ? { at } : {}),
      ...(level === undefined ? {} : { level }),
    }),
    // The last step is the one that made the size.
    [...component, ...(steps?.slice(0, -1) ?? []), ...resize],
    outputs,
  )
  return { recipe, program }
}

interface Made {
  readonly mimeType: string
  readonly length: number
  readonly bytes?: Uint8Array
  readonly size: Box
  readonly planes?: number
  readonly output: OutputOptions
  readonly changes: readonly Change[]
}

/** What was read, and what its samples mean. */
function sourceLines({ place, fit, request }: Job) {
  const { from: file, recipe, note } = request
  const { from, full } = place
  const { region, width = 0, height = 0 } = recipe
  const { meaning } = fit.input ?? {}
  // A drawn page gets any size. Say why a scan or a figure of the same file does not.
  const size = 'session' in file && file.session.inspection.pdf && !fit.size?.resize && fit.size
  const larger =
    size &&
    ((width > size.width && `width of ${count(width)}`) ||
      (height > size.height && `height of ${count(height)}`))
  return [
    `From ${from}${full ? `, ${dimensions(full)} pixels` : ''}${
      region ? `, cut to ${dimensions(region)} at ${region.x}, ${region.y}` : ''
    }.`,
    ...(note ? [note] : []),
    ...(meaning ? [meaning] : []),
    ...(larger ? [`A ${larger} would enlarge the picture, so it was not used.`] : []),
  ]
}

function factsOf(
  job: Job,
  answer: Pick<Answer, 'exact' | 'steps' | 'notes' | 'found'>,
  made: Made,
): Output {
  const { request, place, fit } = job
  const { mimeType, length, bytes, size, planes, output } = made
  const { width, height } = size
  const changes = [...request.changes, ...place.changes, ...made.changes, ...answer.found]
  const finished = saved(job, fit.size?.recipe ?? {}, output, answer.steps)
  return {
    ...(bytes ? { bytes } : {}),
    mimeType,
    size: length,
    width,
    height,
    kind: kindOf(job),
    unchanged: false,
    ...finished,
    exact: answer.exact,
    changes,
    report: [
      outputLine(finished.recipe, size, length, planes),
      ...sourceLines(job),
      ...changes.map(({ message }) => message),
      ...answer.notes,
    ].join('\n'),
  }
}

/** Encode a finished picture until it fits, and make it smaller when no quality fits. */
async function withinLimit(job: Job, answer: Answer): Promise<Output> {
  const { request } = job
  const { recipe, codecs, platform, signal } = request
  const { value } = answer
  if (!(value instanceof Picture)) throw invalidInput('There is no picture')
  const sink = fileSink(request.sink)
  const planned = { width: value.width, height: value.height }
  const nameOf = ({ width, height }: Box) => `${width} x ${height}`
  const made = new Map([[nameOf(planned), { job, answer, picture: value }]])
  /** The picture at another size, from the start. */
  const pictureAt = async (size: OutputSize) => {
    const known = made.get(nameOf(size))
    if (known) return known
    const { maxPixels, ...rest } = recipe
    const next = await jobOf({ ...request, recipe: { ...rest, ...size.recipe } })
    const [answer] = (await runJobs([next])).answers
    if (!(answer?.value instanceof Picture)) throw invalidInput('There is no picture')
    const found = { job: next, answer, picture: answer.value }
    made.set(nameOf(size), found)
    return found
  }
  const { hasAlpha } = value.drawing
  const settings = {
    recipe,
    animated: false,
    hasAlpha,
    signal: signal ? { signal } : {},
  }
  const written = await writeWithinLimit({
    ...settings,
    limit: byteLimit(recipe),
    size: { ...planned, recipe: job.fit.size?.recipe ?? {} },
    ...(sink ? { sink } : {}),
    async render(format, target) {
      const { picture } = await pictureAt(target)
      return renderPicture(picture, settings, format, target.recipe, codecs, platform)
    },
  })
  const { encoding, length, bytes, size } = written
  const found = await pictureAt(size)
  const { drawing, painting } = found.picture
  const { accept, ...kept } = outputOf(recipe)
  const output = {
    ...kept,
    ...painting.chosen,
    ...(hasAlpha && encoding.format === 'jpeg' ? { background: backgroundOf(recipe) } : {}),
    ...encoding,
  }
  return factsOf(found.job, found.answer, {
    mimeType: mimeTypes[encoding.format],
    length,
    ...(bytes ? { bytes } : {}),
    size,
    output,
    changes: [
      ...pictureChanges(drawing, painting, output),
      ...limitChanges({
        ...encoding,
        wanted: encodingFor(encoding.format, recipe).quality,
        limit: byteLimit(recipe),
        size,
        planned,
      }),
    ],
  })
}

/** Convert one input in several ways. The pixels that they share are read once. */
export async function runAll(requests: readonly DataRequest[]): Promise<Output[]> {
  const jobs: Job[] = []
  // Outputs that share a resize step share its Fit for this run.
  const fits = new Map<string, Fit>()
  function share(place: Place, own: Fit, recipe: ConvertRecipe) {
    const keepValues =
      recipe.fit === 'contain' && !!recipe.palette && recipe.palette !== 'grayscale'
    const key = JSON.stringify([place.open, own.step.values, keepValues])
    const fit = fits.get(key) ?? own
    fits.set(key, fit)
    return fit
  }
  for (const request of requests) jobs.push(await jobOf(request, share))
  const { answers } = await runJobs(jobs)
  const outputs: Output[] = []
  for (const [i, job] of jobs.entries()) outputs.push(await finishData(job, answers[i]))
  return outputs
}

async function finishData(job: Job, answer: Answer | undefined): Promise<Output> {
  if (!answer) throw invalidInput('An output is missing')
  const { value } = answer
  let result: Output
  if ('output' in value) {
    const { size: length, ...rest } = value
    result = factsOf(job, answer, { ...rest, length, size: value })
  } else result = await withinLimit(job, answer)
  return job.upload ? job.upload.finish(result) : result
}

export async function runData(request: DataRequest): Promise<Output> {
  const job = await jobOf(request)
  const { answers } = await runJobs([job])
  return finishData(job, answers[0])
}

/** What a conversion would do. No pixels are read. */
export async function explainData(request: DataRequest): Promise<ConvertPlan> {
  const job = await jobOf({ ...request, codecs: request.codecs })
  const { recipe, from } = request
  const { cost } = await runJobs([job], true)
  const { place, fit } = job
  const { size, input } = fit
  if (!size || !input) throw invalidInput('The input gave no image')
  const [first] = encodings({ recipe })
  const { format = recipe.accept?.length === 1 ? recipe.accept[0] : undefined } = recipe
  const { accept, ...output } = outputOf(recipe)
  const finished = format
    ? { ...output, ...(isPictureFormat(format) ? first : { format }) }
    : outputOf(recipe)
  // Preparing the policy can add what a data output cannot keep.
  const changes = [...job.request.changes, ...place.changes]
  const { full = input.image, level, planes } = place
  const region = recipe.region ?? { x: 0, y: 0, width: full.width, height: full.height }
  const pictures = !format || isPictureFormat(format)
  const { channels, type } = input.image
  const bits = 8 * sampleBytes(input.stored ?? type)
  const deep =
    format === 'png' && input.image.kind === 'color' && type === 'uint16' && !recipe.range
  if (pictures && !deep && input.image.kind !== 'labels' && bits > 8)
    changes.push(precisionLoss(bits, 8))
  if (request.describe) {
    const step = fit.resized ?? input
    if (format && !isPictureFormat(format)) {
      changes.push(...sampleLosses(step, format, turnSamples(step, format)))
    } else {
      if (step.southFirst) changes.push(northMessage)
      changes.push(...pictureUnits(step), ...picturePosition(step))
      if (
        step.image.kind !== 'labels' &&
        (isFloat(type) ||
          input.components.some((c) => c.missing.length) ||
          (size.resize?.fit === 'contain' && step.image.kind === 'values'))
      )
        changes.push({
          ...change('MISSING_SAMPLES', 'Some samples may be missing.'),
          possible: true,
        })
    }
  }
  const outputChannels =
    recipe.background === 'transparent' ? (fit.resized?.image.channels ?? channels) : channels
  const pixelBytes = pictures ? Math.min(4, outputChannels) : outputChannels * sampleBytes(type)
  const result: ConvertPlan = {
    ...(format
      ? { mimeType: isPictureFormat(format) ? mimeTypes[format] : mimeTypeOf(format) }
      : {}),
    width: size.width,
    height: size.height,
    kind: kindOf(job),
    unchanged: false,
    ...saved(job, size.recipe, finished),
    exact: !size.resize && !level,
    changes,
    report: [
      `${format ? formatName(format) : 'The format depends on the pixels'}, ${dimensions(size)} pixels${planes ? `, ${count(planes)} planes` : ''}.`,
      ...sourceLines(job),
      ...changes.map(({ message }) => message),
    ].join('\n'),
    reads: {
      fileBytes: 'session' in from ? from.session.inspection.byteLength : 0,
      region,
      scaleDenominator: 1,
    },
    memory: {
      decoderBytes: cost.runs[0]?.plan.peakBytes ?? null,
      outputPixelBytes: size.width * size.height * pixelBytes * (planes ?? 1),
      wholePicture: job.wanted.want.kind === 'picture',
    },
  }
  return job.upload ? job.upload.finish(result) : result
}
