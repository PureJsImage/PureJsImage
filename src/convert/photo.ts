import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type { ImageCodec } from '../codec.ts'
import { sourceFacts } from '../codec.ts'
import { referenceJpegCodecs } from '../decode-scale.ts'
import { deliver, TrialSink } from '../encode-trials.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../errors.ts'
import { fillAlpha, observeVariant } from '../execution-plan-contract.ts'
import type { PipelineExecutionOptions } from '../executor.ts'
import type { ImageExecutionPlanDescription } from '../explain.ts'
import { createImageLibraryForPlatform, type ImageLibrary } from '../image-core.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { checkFrame, fixedPhotoAxes, noPhotoPlane, photoGeometry } from '../inspect/geometry.ts'
import { imageConstraint, imageLimits } from '../inspect/limits.ts'
import { pictureAt } from '../inspect/pictures.ts'
import type { InspectionLimits } from '../inspect/types.ts'
import type { CropOptions } from '../pipeline.ts'
import type { Change, PictureFormat, Program } from '../programs/types.ts'
import type { ImageSink } from '../sink.ts'
import { type ImageInput, type ImageSource, readExactly } from '../source.ts'
import { storedBits } from '../stored-bits.ts'
import type { ImageVariant, VariantOptions } from '../variants.ts'
import type { WorkingMemoryBuffer } from '../working-memory.ts'
import { type Budget, jpegHeaders, refuse, reserveHeaders, unknownMemory } from './convert.ts'
import {
  backgroundOf,
  type Encoding,
  encode,
  encoderChoice,
  encodingFor,
  encodings,
  mimeTypes,
  outputCodec,
  type Picture,
  pictureBytes,
  pictureFormat,
  Renderer,
  type Written,
  writeOptions,
  writePicture,
  writeWithinLimit,
} from './encode.ts'
import { type Held, heldMetadata, safeToKeep } from './metadata.ts'
import { byteLimit, type ConvertRecipe, toProgram } from './recipe.ts'
import {
  alphaChanges,
  blankChanges,
  change,
  count,
  dimensions,
  extraPictures,
  formatName,
  framesChange,
  limitChanges,
  metadataChanges,
  outputLine,
} from './report.ts'
import { SeenRows, watched } from './rows.ts'
import { type OutputSize, outputSize } from './size.ts'
import type { ConvertFacts, ConvertPlan, ManagedMemory } from './types.ts'

type Library = ImageLibrary<ImageInput, Uint8Array>

/** An open file that a picture codec reads. */
export interface PhotoFile {
  readonly codec: ImageCodec
  readonly source: ImageSource
  readonly metadata: PhotoMetadata
  readonly limits: Required<InspectionLimits>
  /** The file has a place on a map, in its own tags or in a file next to it. */
  readonly placed?: boolean
  readonly planner?: PhotoPlanner
  /** The reader that a program names, when it would get samples and no colors otherwise. */
  readonly reader?: string
}

export interface PhotoJob extends AbortOptions {
  readonly budget?: Budget
  readonly platform: FormatPlatform
  readonly codecs: readonly ImageCodec[]
  readonly sink?: ImageSink
}

/** Everything that the headers and the recipe decide together. */
interface Plan {
  readonly file: PhotoFile
  readonly recipe: ConvertRecipe
  readonly frame: number
  readonly frames: number
  /** Keep every frame of an animation. */
  readonly animated: boolean
  readonly geometry: ReturnType<typeof photoGeometry>
  /** The upright rectangle to keep. */
  readonly area: CropOptions
  readonly size: OutputSize
  readonly hasAlpha: boolean
  readonly limit: number
  readonly layer?: string
  /** What the pixels of the chosen picture leave out. */
  readonly missing: string | undefined
  readonly signal: { readonly signal?: AbortSignal }
}

const animatedFormats: readonly PictureFormat[] = ['gif', 'webp', 'png', 'avif']
// A receiver with a list of formats takes still pictures, so only one named format keeps frames.
const isAnimated = ({ codec, metadata }: PhotoFile, { format, accept, frame }: ConvertRecipe) =>
  frame === undefined &&
  animatedFormats.some((name) => name === (format ?? (accept?.length === 1 && accept[0]))) &&
  codec.createAnimationDecoder !== undefined &&
  (metadata.frames ?? 1) > 1

async function planPhoto(
  whole: PhotoFile,
  recipe: ConvertRecipe,
  { signal }: AbortOptions,
): Promise<Plan> {
  const { dataset, axes, at, channel, region, frame = 0 } = recipe
  const file = { ...whole, ...pictureAt({ kind: 'image', ...whole }, dataset) }
  const { codec, source, metadata, limits } = file
  if (axes) throw fixedPhotoAxes()
  if (at || channel !== undefined) throw noPhotoPlane(recipe)
  const { frames = 1 } = metadata
  checkFrame(frame, frames)
  const layers = whole.metadata.pictures?.layers
  const list =
    layers && (dataset || metadata.unsupportedPreview) ? await layers(dataset ?? 0) : undefined
  const layer = list?.items.find(
    (item) => item.dataset !== undefined && (!dataset || item.dataset === dataset),
  )
  const label = layer && `layer ${layer.index}${layer.name ? ` ${JSON.stringify(layer.name)}` : ''}`
  if (metadata.unsupportedPreview) {
    const hint = layer ? ` For ${label}, set "dataset" to ${layer.dataset}.` : ''
    throw unsupportedOperation(metadata.unsupportedPreview + hint)
  }
  // TIFF pages may carry different sizes and orientation tags.
  const page =
    frame > 0 && codec[sourceFacts]?.frameGeometry
      ? await codec.metadata(source, imageLimits(limits, codec), {
          frame,
          ...(signal ? { signal } : {}),
        })
      : metadata
  if (page !== metadata) file.metadata = page
  const issue = imageConstraint(page, limits, codec)
  if (issue) throw issue
  const geometry = photoGeometry(page)
  const { width, height } = geometry
  const area = region ?? { x: 0, y: 0, width, height }
  if (area.x + area.width > width || area.y + area.height > height)
    throw invalidInput(
      `"region" reaches ${count(area.x + area.width)} x ${count(area.y + area.height)}, outside the picture of ${count(width)} x ${count(height)} upright pixels.`,
    )
  return {
    file,
    recipe,
    frame,
    frames,
    animated: isAnimated(file, recipe),
    geometry,
    area,
    size: outputSize(area, recipe, backgroundOf(recipe)),
    // WebP has an alpha hint. A GIF frame can leave part of the canvas uncovered.
    hasAlpha:
      page.hasAlpha || (!!recipe.background && (codec.format === 'webp' || codec.format === 'gif')),
    limit: byteLimit(recipe),
    ...(label ? { layer: label } : {}),
    missing: await metadata.notDrawn?.(),
    signal: signal ? { signal } : {},
  }
}

/** Only a PNG takes more than 8 bits. These decoders give them when no other format is asked for. */
const keepsDepth = ({ file: { codec, metadata }, animated }: Plan, format: PictureFormat) =>
  format === 'png' && !animated && storedBits(metadata) > 8 && !!codec[sourceFacts]?.deepColor

/** The picture as displayed: the region cut out and turned upright. */
async function openPicture(plan: Plan, formats: readonly PictureFormat[], job: PhotoJob) {
  const { file, recipe, frame, frames, animated, geometry, hasAlpha, signal } = plan
  const { codec, source, limits, metadata } = file
  const others = formats.filter((format) => format !== codec.format)
  const outputs = await Promise.all(
    others.map((format) => outputCodec(format, job.codecs, job.platform)),
  )
  const library: Library = createImageLibraryForPlatform([codec, ...outputs], job.platform)
  const normalize = codec[sourceFacts]?.normalizeDepth
  const deep = formats.every((format) => keepsDepth(plan, format))
  let image: Picture = await library.open(source, {
    limits: imageLimits(limits, codec),
    colorOutput: deep && !normalize ? 'preserve' : 'srgb',
    ...(normalize && hasAlpha ? { alphaOutput: 'straight' } : {}),
    ...(animated ? { animated } : frames > 1 || metadata.animation ? { frame } : {}),
    tolerantDecoding: recipe.tolerantDecoding,
    ...signal,
  })
  if (recipe.region) image = image.crop(geometry.stored(recipe.region))
  image = image.autoOrient()
  // JPEG XL samples do not have to fill whole bytes.
  return normalize
    ? image.convertPixelFormat({ format: `${hasAlpha ? 'rgba' : 'rgb'}${deep ? 16 : 8}` })
    : image
}

async function writePhoto(plan: Plan, job: PhotoJob, original?: Uint8Array): Promise<Written> {
  const { recipe, limit, size } = plan
  const format = pictureFormat(recipe)
  if (!format || limit < Infinity) {
    const images = new Map<PictureFormat, Picture>()
    return writeWithinLimit({
      ...plan,
      original,
      ...(job.sink ? { sink: job.sink } : {}),
      async render(format, target) {
        const image = images.get(format) ?? (await openPicture(plan, [format], job))
        images.set(format, image)
        return new Renderer(plan, image, target)
      },
    })
  }
  const encoding = encodingFor(format, recipe)
  const rendered = new Renderer(plan, await openPicture(plan, [format], job), size)
  const file = await writePicture(job.platform, job.sink, (sink) =>
    rendered.write(encoding, sink, false),
  )
  return { encoding, size, ...file, seen: rendered.seen }
}

/** What the headers alone tell about the loss. */
function plannedChanges(plan: Plan, held: Held): Change[] {
  const { file, frame, frames, animated, geometry, missing } = plan
  return [
    ...(geometry.orientation > 1
      ? [
          change(
            'TURNED',
            `Turned upright. The file stores the picture with orientation ${geometry.orientation}.`,
          ),
        ]
      : []),
    ...(frames > 1 && !animated
      ? [
          file.codec[sourceFacts]?.pageSizes
            ? change(
                'FRAMES_DROPPED',
                `The file has ${count(frames)} pages. The output shows page ${frame + 1} ("frame" ${frame}).`,
              )
            : framesChange(frames, frame),
        ]
      : []),
    ...(file.metadata.displayChange ? [file.metadata.displayChange] : []),
    ...extraPictures(file.metadata),
    ...(missing ? [change('PARTS_NOT_DRAWN', missing)] : []),
    ...(file.placed
      ? [change('POSITION_DROPPED', 'The file has a place on a map. The output has none.')]
      : []),
    ...metadataChanges(held, true),
  ]
}

function writtenChanges(plan: Plan, { encoding, size, seen }: Written): Change[] {
  const { file, recipe, limit, animated } = plan
  const { format } = encoding
  const wanted = encodingFor(format, recipe).quality
  const changes: Change[] = []
  const bits = storedBits(file.metadata)
  const kept = format === 'png' && !animated ? (seen?.bits ?? 8) : 8
  if (bits > kept)
    changes.push(change('PRECISION_REDUCED', `${bits} bits for each sample became ${kept}.`))
  if (seen?.damage) changes.push(change('SOURCE_SHORTENED', seen.damage))
  if (seen) changes.push(...alphaChanges(seen, format, recipe.background))
  changes.push(...limitChanges({ ...encoding, wanted, limit, size, planned: plan.size }))
  if (seen) changes.push(...blankChanges(seen, format === 'jpeg'))
  return changes
}

/** The recipe that gives this output again, whatever the pixels decided. */
function finishedRecipe(plan: Plan, encoding: Encoding, size: OutputSize): ConvertRecipe {
  const { recipe, frame, frames, animated, hasAlpha } = plan
  const { dataset, region, maxBytes, maxBase64Bytes, tolerantDecoding } = recipe
  const { format } = encoding
  const filled = (format === 'jpeg' && hasAlpha) || recipe.background
  return {
    version: 1,
    ...(dataset ? { dataset } : {}),
    ...(frames > 1 && !animated ? { frame } : {}),
    ...(tolerantDecoding === undefined ? {} : { tolerantDecoding }),
    ...(region ? { region } : {}),
    ...size.recipe,
    ...(filled ? { background: backgroundOf(recipe) } : {}),
    ...encoding,
    ...(maxBytes === undefined ? {} : { maxBytes }),
    ...(maxBase64Bytes === undefined ? {} : { maxBase64Bytes }),
  }
}

const sourceLine = ({ file, geometry, recipe, layer }: Plan) => {
  const { metadata } = file
  const print = metadata.colorSpace === 'cmyk' || metadata.colorSpace === 'ycck'
  const { region, dataset } = recipe
  return `From ${file.codec[sourceFacts]?.name ?? formatName(metadata.format)}${layer ? `, ${layer} ("dataset" ${dataset})` : dataset ? `, "dataset" ${dataset}` : ''}, ${dimensions(geometry)} pixels${print ? ' in CMYK' : ''}${
    region ? `, cut to ${dimensions(region)} at ${region.x}, ${region.y}` : ''
  }.`
}

function facts(plan: Plan, written: Written, held: Held): ConvertFacts {
  const { encoding, size, length } = written
  const { format } = encoding
  const recipe = finishedRecipe(plan, encoding, size)
  const changes = [...plannedChanges(plan, held), ...writtenChanges(plan, written)]
  const { width, height } = size
  return {
    mimeType: mimeTypes[format],
    size: length,
    width,
    height,
    kind: 'color',
    unchanged: false,
    recipe,
    ...(plan.animated ? {} : { program: toProgram(recipe, plan.file) }),
    exact: !size.resize && !written.seen?.damage,
    changes,
    report: [
      outputLine(encoding, size, length, undefined, plan.animated ? plan.frames : undefined),
      sourceLine(plan),
      ...changes.map(({ message }) => message),
      ...programNote(plan),
    ].join('\n'),
  }
}

interface FittingFile {
  readonly bytes: Uint8Array
  readonly program?: Program
}

/** The bytes of a file that already is what the receiver takes. */
async function fittingFile(plan: Plan): Promise<FittingFile | undefined> {
  const { file, recipe, size, limit, frames, geometry, signal } = plan
  const { codec, source, metadata } = file
  const { colorSpace, bitDepth = 8 } = metadata
  if (
    !recipe.accept?.some((format) => format === codec.format) ||
    recipe.region ||
    size.resize ||
    source.size > limit ||
    frames > 1 ||
    metadata.animation ||
    geometry.orientation > 1 ||
    colorSpace === 'cmyk' ||
    colorSpace === 'ycck' ||
    (codec.format === 'jpeg' && bitDepth > 8)
  )
    return
  // The result must not share memory with the input. `slice` of a Node.js Buffer does.
  const bytes = Uint8Array.from(await readExactly(source, 0, source.size, signal))
  const limits = imageLimits(file.limits, codec)
  const kept = await safeToKeep(codec, bytes, limits)
  if (!kept) return
  // Re-encoding may need more bytes. The original budget applies only to the recipe.
  if (codec.format === 'png') return { bytes, program: toProgram({ format: 'png' }, file) }
  if (kept.losslessWebp)
    return { bytes, program: toProgram({ format: 'webp', lossless: true }, file) }
  return { bytes }
}

function unchangedFacts(
  { file, recipe, size }: Plan,
  { bytes: { length }, program }: FittingFile,
): ConvertFacts {
  const { codec } = file
  const { choose, ...kept } = recipe
  const { width, height } = size
  return {
    mimeType: codec.mimeTypes[0] ?? file.metadata.mimeType,
    size: length,
    width,
    height,
    kind: 'color',
    unchanged: true,
    recipe: { version: 1, ...kept },
    ...(program ? { program } : {}),
    exact: true,
    changes: [],
    report: [
      outputLine(codec, size, length),
      'The file already fits, so it came back unchanged.',
      ...(program
        ? []
        : ['Use "recipe" to repeat this result. A program would encode the file again.']),
    ].join('\n'),
  }
}

/** A program works on one picture, unlike the recipe. */
const programNote = ({ animated, frames }: Plan) =>
  animated
    ? [`Use "recipe" to repeat all ${count(frames)} frames. A program makes one picture.`]
    : []

const held = ({ file, frame, signal }: Plan) =>
  heldMetadata(file.codec, file.source, imageLimits(file.limits, file.codec), frame, signal.signal)

interface PhotoBuffers {
  readonly buffers: readonly WorkingMemoryBuffer[]
  readonly explained?: ImageExecutionPlanDescription
  readonly jpeg?: Picture
  readonly codec?: ImageCodec
  readonly reason?: string
}

type PhotoPlanner = (
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  enforce: boolean,
) => Promise<PhotoBuffers | string>

/** Choose once, before a codec can allocate metadata. Only convert enforces the limit. */
export async function preparePhotoMemory(
  codec: ImageCodec,
  source: ImageSource,
  budget?: Budget,
): Promise<PhotoPlanner> {
  if (codec.format === 'png') {
    const { pngWorkingMemory } = await import('../png-working-memory.ts')
    if (budget) {
      const { reason, missing } = await pngWorkingMemory({ codec, source }, (bytes) =>
        reserveHeaders(budget, bytes),
      )
      if (reason) refuse(unknownMemory(budget, reason), missing ? { missing } : undefined)
    }
    return async ({ file, recipe }, _job, { destination }) => {
      const result = await pngWorkingMemory(file, recipe, destination)
      return result.buffers ? result : (result.reason ?? 'No PNG bound is available.')
    }
  }
  if (codec.format === 'jpeg' && referenceJpegCodecs.get(codec)?.metadata === codec.metadata) {
    if (budget) reserveHeaders(budget, jpegHeaders)
    return jpegBuffers
  }
  const reason = 'Choose the built-in JPEG or PNG codec for a managed resize.'
  if (budget) refuse(unknownMemory(budget, reason))
  return async () => reason
}

/** Each format plans from the open file and recipe. Return a reason when a buffer is unknown. */
async function photoBuffers(
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  enforce: boolean,
): Promise<PhotoBuffers | string> {
  const { file, recipe, limit } = plan
  const trials = limit < Infinity
  if (trials && (recipe.fit ?? 'inside') === 'inside')
    return 'With fit "inside", maxBytes or maxBase64Bytes can try smaller sizes with different resize buffers.'
  if (recipe.accept) return 'Set one output format to avoid trial encodes.'
  if (recipe.region) return 'There is no managed memory bound for a crop.'
  if (!file.planner) return 'There is no managed memory bound for this reader.'
  if (recipe.format !== file.codec.format)
    return 'Choose the same input and output format for a managed resize.'
  return file.planner(plan, job, budget, enforce)
}

const jpegBuffers: PhotoPlanner = async (plan, job, budget, enforce) => {
  const { recipe, size, limit, signal } = plan
  const trials = limit < Infinity
  if (!size.resize) return 'Choose a smaller size to use the JPEG resize bound.'
  if (plan.frames !== 1 || plan.animated) return 'The JPEG bound requires one picture.'
  const { decoderBytes } = await import('../working-memory.ts')
  if (enforce) reserveHeaders(budget, jpegHeaders + decoderBytes)
  const { explainImage } = await import('../explain.ts')
  const image = await openPicture(plan, ['jpeg'], job)
  const jpeg = encode(image.resize(size.resize), encodingFor('jpeg', recipe), plan)
  let explained: ImageExecutionPlanDescription
  try {
    // Planning must return the requirement even when the requested limit is tiny.
    explained = await explainImage(jpeg, {
      ...signal,
      destination: trials ? 'collect' : budget.destination,
      maxWorkingBytes: Number.MAX_SAFE_INTEGER,
    })
  } catch (error) {
    throwIfAborted(signal.signal)
    if (error instanceof ImageError && error.code === 'UNSUPPORTED_OPERATION') return error.message
    throw error
  }
  const pass = explained.workingMemory
  if (!pass) return 'The JPEG decoder did not provide a memory bound.'
  const outputs = ['output']
  const buffers: WorkingMemoryBuffer[] = [{ kind: 'headers', bytes: jpegHeaders, outputs }]
  for (const buffer of pass.buffers) {
    // Only the conversion plan lists the profile separately from the JPEG decoder.
    if (buffer.kind === 'decoder' && buffer.bytes > decoderBytes) {
      buffers.push({ ...buffer, bytes: decoderBytes })
      buffers.push({ kind: 'icc', bytes: buffer.bytes - decoderBytes, outputs })
    } else if (!trials || buffer.kind !== 'collection') buffers.push(buffer)
    else {
      // findQuality holds the best file and the current trial. After the
      // search the result replaces the trial. Quality never exceeds the first,
      // so its file and scratch bounds cover every pass.
      buffers.push({ kind: 'trials', bytes: 101 + Math.min(2 * limit, buffer.bytes), outputs })
    }
  }
  return { jpeg, explained, buffers }
}

async function managedPhoto(
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  enforce: boolean,
): Promise<{
  memory: ManagedMemory
  explained?: ImageExecutionPlanDescription
  jpeg?: Picture
  codec?: ImageCodec
}> {
  const result = await photoBuffers(plan, job, budget, enforce)
  throwIfAborted(job.signal)
  if (typeof result === 'string') return { memory: unknownMemory(budget, result) }
  const { buffers, reason, ...execution } = result
  const requiredBytes = buffers.reduce((sum, buffer) => sum + buffer.bytes, 0)
  if (!Number.isSafeInteger(requiredBytes))
    return { memory: unknownMemory(budget, 'The bound exceeds the safe integer range.') }
  const fits = requiredBytes <= budget.maxBytes
  return {
    ...execution,
    memory: {
      ...budget,
      buffers,
      requiredBytes,
      status: fits ? 'fits' : 'over',
      reason: fits
        ? (reason ?? 'The resize fits maxManagedBytes.')
        : `The resize needs ${requiredBytes} bytes, above maxManagedBytes (${budget.maxBytes}).${reason ? ` ${reason}` : ''}`,
    },
  }
}

async function writeManagedJpeg(
  plan: Plan,
  job: PhotoJob,
  jpeg: Picture,
  maxBytes: number,
): Promise<Written> {
  const { encodeWithBudget } = await import('../variants.ts')
  const { sink } = job
  let length = 0
  let seen: SeenRows | undefined
  const options: VariantOptions & { maxWorkingBytes: number; sink?: ImageSink } = {
    ...plan.signal,
    maxWorkingBytes: maxBytes - jpegHeaders,
    [observeVariant](_name, encoder, request) {
      seen = new SeenRows(request, false)
      return watched(encoder, seen)
    },
    ...(sink
      ? {
          sink: {
            ...sink,
            close: () => sink.close(),
            abort: (reason: unknown) => sink.abort(reason),
            write(chunk: Uint8Array) {
              length += chunk.length
              return sink.write(chunk)
            },
          },
        }
      : {}),
  }
  const bytes = await encodeWithBudget(jpeg, options).catch((error: unknown) => {
    // A progressive scan can reveal a profile that the headers did not include.
    if (
      !length &&
      !seen &&
      job.budget &&
      error instanceof ImageError &&
      error.code === 'UNSUPPORTED_OPERATION'
    )
      refuse(unknownMemory(job.budget, error.message))
    throw error
  })
  if (seen) seen.damage = jpeg.damage?.message
  return {
    encoding: encodingFor('jpeg', plan.recipe),
    size: plan.size,
    seen,
    length: bytes?.length ?? length,
    ...(bytes ? { bytes: pictureBytes(bytes) } : {}),
  }
}

// Use the ordinary quality search. Run each trial through the guarded
// decoder instead of retaining the rendered frame between attempts.
async function managedTrials(plan: Plan, job: PhotoJob, maxBytes: number) {
  class TrialRenderer extends Renderer {
    override async write(encoding: Encoding, sink: ImageSink) {
      const jpeg = encode(this.image, encoding, plan)
      const written = await writeManagedJpeg(plan, { ...job, sink }, jpeg, maxBytes)
      this.seen = written.seen
    }
  }
  return writeWithinLimit({
    ...plan,
    ...(job.sink && { sink: job.sink }),
    async render(format, target) {
      return new TrialRenderer(plan, await openPicture(plan, [format], job), target)
    },
  })
}

// Only a complete plan can give a required byte count or suggest another destination.
function refusePhoto(memory: ManagedMemory): never {
  const { requiredBytes, maxBytes, buffers } = memory
  if (requiredBytes === undefined) refuse(memory)
  const collection = buffers.find((buffer) => buffer.kind === 'collection')
  const sink = requiredBytes - (collection?.bytes ?? 0)
  if (sink > maxBytes)
    refuse(
      {
        ...memory,
        reason: `No path fits maxManagedBytes (${maxBytes}). A sink needs ${sink} bytes.`,
      },
      { required: sink },
    )
  refuse(memory, {
    required: requiredBytes,
    alternatives: [{ change: 'sink', sameOutput: true, requiredBytes: sink }],
  })
}

export async function convertManagedPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
  budget: Budget,
) {
  const plan = await planPhoto(file, recipe, job)
  const { memory, jpeg, codec } = await managedPhoto(plan, job, budget, true)
  if (memory.status !== 'fits') refusePhoto(memory)
  const metadata = await held(plan)
  const trials = memory.buffers.find((buffer) => buffer.kind === 'trials')
  const written = trials
    ? await managedTrials(plan, job, memory.maxBytes - trials.bytes)
    : jpeg
      ? await writeManagedJpeg(plan, job, jpeg, memory.maxBytes)
      : await writePhoto(codec ? { ...plan, file: { ...plan.file, codec } } : plan, job)
  const result = facts(plan, written, metadata)
  return written.bytes ? { ...result, bytes: written.bytes } : result
}

export async function convertPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
): Promise<ConvertFacts & { readonly bytes?: Uint8Array }> {
  const plan = await planPhoto(file, recipe, job)
  const same = await fittingFile(plan)
  if (same && !(recipe.background && plan.hasAlpha)) {
    const result = unchangedFacts(plan, same)
    if (!job.sink) return { ...result, bytes: same.bytes }
    const copy = new TrialSink(Infinity)
    await copy.write(same.bytes)
    await deliver(copy, job.sink, job.signal)
    return result
  }
  const metadata = await held(plan)
  const written = await writePhoto(plan, job, same?.bytes)
  const result =
    same && written.unchanged ? unchangedFacts(plan, same) : facts(plan, written, metadata)
  return written.bytes ? { ...result, bytes: written.bytes } : result
}

/** Several outputs. The plain ones share one decode, or two when some keep more than 8 bits. */
export async function convertPhotos(
  file: PhotoFile,
  recipes: Readonly<Record<string, ConvertRecipe>>,
  job: PhotoJob,
): Promise<Record<string, ConvertFacts & { readonly bytes?: Uint8Array }>> {
  const results: Record<string, ConvertFacts & { readonly bytes?: Uint8Array }> = {}
  const shared: {
    name: string
    plan: Plan
    encoding: Encoding
    format: 'jpeg' | 'png' | 'webp' | 'avif'
  }[] = []
  for (const [name, recipe] of Object.entries(recipes)) {
    const plan = await planPhoto(file, recipe, job)
    const { format } = recipe
    if (
      format &&
      (format === 'jpeg' || format === 'png' || format === 'webp' || format === 'avif') &&
      plan.limit === Infinity &&
      !plan.animated &&
      !recipe.region &&
      !file.codec[sourceFacts]?.normalizeDepth &&
      (shared[0]?.plan.frame ?? plan.frame) === plan.frame &&
      (shared[0]?.plan.recipe.dataset ?? 0) === (recipe.dataset ?? 0)
    )
      shared.push({ name, plan, encoding: encodingFor(format, recipe), format })
  }
  for (const deep of [true, false]) {
    const group = shared.filter(({ plan, format }) => keepsDepth(plan, format) === deep)
    const [first] = group
    if (!first || group.length === 1) continue
    const { variants } = await import('../variants.ts')
    const seen = new Map<string, SeenRows>()
    const image = await openPicture(first.plan, [...new Set(group.map((s) => s.format))], job)
    const requests: Record<string, ImageVariant & PipelineExecutionOptions> = {}
    for (const { name, plan, encoding, format } of group) {
      const { width, height } = plan.size
      requests[name] = {
        ...(plan.size.resize ?? { width, height, fit: 'fill' }),
        ...encoderChoice({ ...encoding, format }, plan),
        ...writeOptions(plan.recipe, encoding),
      }
    }
    const files = await variants(image, requests, {
      ...first.plan.signal,
      [observeVariant](name, encoder, request) {
        const rows = new SeenRows(request, false)
        seen.set(name, rows)
        return watched(encoder, rows)
      },
    })
    const metadata = await held(first.plan)
    for (const { name, plan, encoding } of group) {
      const data = files[name]
      const rows = seen.get(name)
      if (rows && requests[name]?.[fillAlpha]?.transparent) rows.transparent = true
      if (rows) rows.damage = image.damage?.message
      if (!data) throw invalidInput('An output is missing')
      const bytes = pictureBytes(data)
      const written: Written = {
        encoding,
        size: plan.size,
        length: bytes.length,
        seen: rows,
      }
      results[name] = { ...facts(plan, written, metadata), bytes }
    }
  }
  const ordered: typeof results = {}
  for (const [name, recipe] of Object.entries(recipes))
    ordered[name] = results[name] ?? (await convertPhoto(file, recipe, job))
  return ordered
}

/** The plan of a photo. Its pixels are not decoded. */
export async function explainPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
): Promise<ConvertPlan> {
  const plan = await planPhoto(file, recipe, job)
  const { size, area, animated } = plan
  // Headers alone cannot establish that every alpha sample is solid.
  const same =
    job.budget || (recipe.background && plan.hasAlpha) ? undefined : await fittingFile(plan)
  const [first] = encodings(plan)
  if (!first) throw invalidInput('Set "format" or "accept".')
  const reads = {
    fileBytes: file.source.size,
    region: plan.geometry.stored(area),
    scaleDenominator: 1,
  }
  const outputPixelBytes = size.width * size.height * (plan.hasAlpha ? 4 : 3)
  const memory = { decoderBytes: null, outputPixelBytes, wholePicture: false }
  if (same) {
    const { size: _size, ...result } = unchangedFacts(plan, same)
    return { ...result, reads, memory }
  }
  const fixed = recipe.format !== undefined || recipe.accept?.length === 1
  const changes = plannedChanges(plan, await held(plan))
  const finished = fixed
    ? finishedRecipe(plan, first, size)
    : { version: 1 as const, ...recipe, ...size.recipe }
  const result = {
    ...(fixed ? { mimeType: mimeTypes[first.format] } : {}),
    width: size.width,
    height: size.height,
    kind: 'color' as const,
    unchanged: false,
    recipe: finished,
    ...(animated ? {} : { program: toProgram(finished, plan.file) }),
    exact: !size.resize,
    changes,
    report: [
      `${fixed ? formatName(first.format) : 'The format depends on the pixels'}, ${dimensions(size)} pixels.`,
      sourceLine(plan),
      ...changes.map(({ message }) => message),
      ...programNote(plan),
    ].join('\n'),
  }
  const managed = job.budget && (await managedPhoto(plan, job, job.budget, false))
  if (managed && !managed.explained)
    return {
      ...result,
      reads,
      memory: { ...memory, wholePicture: animated },
      managedMemory: managed.memory,
    }
  if (animated) return { ...result, reads, memory: { ...memory, wholePicture: true } }
  const { explainImage } = await import('../explain.ts')
  const image = managed?.jpeg ?? (await openPicture(plan, [first.format], job))
  const explained =
    managed?.explained ??
    (await explainImage(encode(size.resize ? image.resize(size.resize) : image, first, plan), {
      ...plan.signal,
    }))
  const {
    decoderWorkingBytes,
    outputPixelBytes: pixels,
    fullFrameTransform,
  } = explained.memoryEstimate
  return {
    ...result,
    ...(managed ? { managedMemory: managed.memory } : {}),
    reads: {
      ...reads,
      region: { ...explained.decoderRegion },
      scaleDenominator: explained.scaleDenominator,
    },
    memory: {
      decoderBytes: decoderWorkingBytes,
      outputPixelBytes: pixels,
      wholePicture: fullFrameTransform,
    },
  }
}
