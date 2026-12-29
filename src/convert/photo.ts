import type { AbortOptions } from '../abort.ts'
import type { ImageCodec } from '../codec.ts'
import { sourceFacts } from '../codec.ts'
import { deliver, TrialSink } from '../encode-trials.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { fillAlpha, observeVariant } from '../execution-plan-contract.ts'
import type { PipelineExecutionOptions } from '../executor.ts'
import { createImageLibraryForPlatform, type ImageLibrary } from '../image-core.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { checkFrame, fixedPhotoAxes, noPhotoPlane, photoGeometry } from '../inspect/geometry.ts'
import { imageConstraint, imageLimits } from '../inspect/limits.ts'
import { pictureAt } from '../inspect/pictures.ts'
import type { InspectionLimits } from '../inspect/types.ts'
import type { CropOptions } from '../pipeline.ts'
import { pixelStorage } from '../pixel.ts'
import type { Change, PictureFormat, Program } from '../programs/types.ts'
import type { ImageSink } from '../sink.ts'
import { type ImageInput, type ImageSource, readExactly } from '../source.ts'
import { storedBits } from '../stored-bits.ts'
import type { ImageVariant } from '../variants.ts'
import { type Budget, photoStrategy } from './budget.ts'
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
import type { PhotoPlanner } from './managed.ts'
import { type Held, heldMetadata, safeToKeep } from './metadata.ts'
import { byteLimit, type ConvertRecipe, pick, toProgram } from './recipe.ts'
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
  turnedChange,
} from './report.ts'
import { precisionLoss, SeenRows, watched } from './rows.ts'
import { type OutputSize, outputSize } from './size.ts'
import type { ConvertFacts, ConvertPlan } from './types.ts'
import type { PreparedUpload, UploadOptions } from './upload.ts'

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
  /** A camera can supply different previews for different output sizes. */
  readonly previews?: ReadonlyMap<ConvertRecipe, PhotoFile>
  /** The reader that a program names, when it would get samples and no colors otherwise. */
  readonly reader?: string
}

export interface PhotoJob extends AbortOptions, UploadOptions {
  readonly budget?: Budget
  readonly platform: FormatPlatform
  readonly codecs: readonly ImageCodec[]
  readonly sink?: ImageSink
}

/** Everything that the headers and the recipe decide together. */
export interface Plan {
  readonly upload?: PreparedUpload | undefined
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

export async function planPhoto(
  whole: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
): Promise<Plan> {
  const { signal } = job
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
  const plan: Plan = {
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
  if (!job.prepareUpload) return plan
  return { ...plan, upload: await job.prepareUpload({ plan, job }) }
}

/** Only a PNG takes more than 8 bits. These decoders give them when no other format is asked for. */
const keepsDepth = ({ file: { codec, metadata }, animated }: Plan, format: PictureFormat) =>
  format === 'png' && !animated && storedBits(metadata) > 8 && !!codec[sourceFacts]?.deepColor

/** The picture as displayed: the region cut out and turned upright. */
export async function openPicture(plan: Plan, formats: readonly PictureFormat[], job: PhotoJob) {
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
    colorOutput: plan.upload?.policy?.colorOutput ?? (deep && !normalize ? 'preserve' : 'srgb'),
    ...(normalize && hasAlpha ? { alphaOutput: 'straight' } : {}),
    ...(animated ? { animated } : frames > 1 || metadata.animation ? { frame } : {}),
    tolerantDecoding: recipe.tolerantDecoding,
    ...signal,
  })
  if (recipe.region) image = image.crop(geometry.stored(recipe.region))
  image = image.autoOrient()
  // JPEG XL samples do not have to fill whole bytes.
  const displayed = normalize
    ? image.convertPixelFormat({ format: `${hasAlpha ? 'rgba' : 'rgb'}${deep ? 16 : 8}` })
    : image
  const format = formats[0]
  return format && plan.upload?.policy ? plan.upload.policy.apply(displayed, format) : displayed
}

export async function writePhoto(
  plan: Plan,
  job: PhotoJob,
  original?: Uint8Array,
): Promise<Written> {
  const { recipe, file } = plan
  if (!plan.animated || recipe.background || (recipe.format ?? recipe.accept?.[0]) !== 'gif')
    return writePrepared(plan, job, original)

  // GIF makes soft edges clear or solid. Look at the resized frames of the last trial.
  const codec =
    file.codec.format === 'gif' ? file.codec : await outputCodec('gif', job.codecs, job.platform)
  const create = codec.createAnimationEncoder
  if (!create) return writePrepared(plan, job, original)
  let seen: SeenRows | undefined
  const gif: ImageCodec = {
    ...codec,
    async createAnimationEncoder(sink, request) {
      const encoder = await create.call(codec, sink, request)
      const rows = new SeenRows(request, false)
      seen = rows
      return {
        async frame(options) {
          const frame = await encoder.frame(options)
          return watched(frame, rows)
        },
        finish: () => encoder.finish(),
        async abort(reason) {
          await encoder.abort?.(reason)
        },
      }
    },
  }
  const written = await writePrepared(
    file.codec === codec ? { ...plan, file: { ...file, codec: gif } } : plan,
    { ...job, codecs: [gif, ...job.codecs] },
    original,
  )
  return seen?.partial ? { ...written, seen } : written
}

async function writePrepared(plan: Plan, job: PhotoJob, original?: Uint8Array): Promise<Written> {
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
  const changes: Change[] = []
  if (geometry.orientation > 1) changes.push(turnedChange(geometry.orientation))
  if (frames > 1 && !animated)
    changes.push(
      file.codec[sourceFacts]?.pageSizes
        ? change(
            'FRAMES_DROPPED',
            `The file has ${count(frames)} pages. The output shows page ${frame + 1} ("frame" ${frame}).`,
          )
        : framesChange(frames, frame),
    )
  if (file.metadata.displayChange) changes.push(file.metadata.displayChange)
  changes.push(...extraPictures(file.metadata))
  if (missing) changes.push(change('PARTS_NOT_DRAWN', missing))
  if (file.placed)
    changes.push(change('POSITION_DROPPED', 'The file has a place on a map. The output has none.'))
  changes.push(...(plan.upload?.policy?.changes(held) ?? metadataChanges(held, true)))
  return changes
}

function writtenChanges(plan: Plan, { encoding, size, seen }: Written): Change[] {
  const { file, recipe, limit, animated } = plan
  const { format } = encoding
  const wanted = encodingFor(format, recipe).quality
  const changes: Change[] = []
  const bits = storedBits(file.metadata)
  const kept = format === 'png' && !animated ? (seen?.bits ?? 8) : 8
  if (bits > kept) changes.push(precisionLoss(bits, kept))
  if (seen?.damage) changes.push(change('SOURCE_SHORTENED', seen.damage))
  if (seen) changes.push(...alphaChanges(seen, format, recipe.background))
  changes.push(...limitChanges({ ...encoding, wanted, limit, size, planned: plan.size }))
  if (seen) changes.push(...blankChanges(seen, format === 'jpeg'))
  return changes
}

/** The recipe that gives this output again, whatever the pixels decided. */
function finishedRecipe(plan: Plan, encoding: Encoding, size: OutputSize): ConvertRecipe {
  const { recipe, frame, frames, animated, hasAlpha } = plan
  const { dataset } = recipe
  const { format } = encoding
  const filled = (format === 'jpeg' && hasAlpha) || recipe.background
  return {
    version: 1,
    ...pick(recipe, ['metadata', 'color']),
    ...(dataset ? { dataset } : {}),
    ...(frames > 1 && !animated ? { frame } : {}),
    ...pick(recipe, ['tolerantDecoding', 'region']),
    ...size.recipe,
    ...(filled ? { background: backgroundOf(recipe) } : {}),
    ...encoding,
    ...pick(recipe, ['maxBytes', 'maxBase64Bytes']),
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

export function facts(plan: Plan, written: Written, held: Held): ConvertFacts {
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
    ...(plan.animated || plan.upload?.policy ? {} : { program: toProgram(recipe, plan.file) }),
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
    plan.upload?.policy?.allowOriginal === false ||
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
    ...(program && !recipe.metadata && !recipe.color ? { program } : {}),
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

export const held = ({ file, frame, signal }: Plan) =>
  heldMetadata(file.codec, file.source, imageLimits(file.limits, file.codec), frame, signal.signal)

export async function convertPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
  prepared?: Plan,
): Promise<ConvertFacts & { readonly bytes?: Uint8Array }> {
  const plan = prepared ?? (await planPhoto(file, recipe, job))
  const same = await fittingFile(plan)
  if (same && !(recipe.background && plan.hasAlpha)) {
    const result = unchangedFacts(plan, same)
    if (job.sink) {
      const copy = new TrialSink(Infinity)
      await copy.write(same.bytes)
      await deliver(copy, job.sink, job.signal)
    }
    const output = job.sink ? result : { ...result, bytes: same.bytes }
    return plan.upload ? plan.upload.finish(output) : output
  }
  const metadata = await held(plan)
  const written = await writePhoto(plan, job, same?.bytes)
  const result =
    same && written.unchanged ? unchangedFacts(plan, same) : facts(plan, written, metadata)
  const output = written.bytes ? { ...result, bytes: written.bytes } : result
  return plan.upload ? plan.upload.finish(output, written) : output
}

/** Several outputs. The plain ones share one decode, or two when some keep more than 8 bits. */
export async function convertPhotos(
  file: PhotoFile,
  recipes: Readonly<Record<string, ConvertRecipe>>,
  job: PhotoJob,
  maxWorkingBytes?: number,
): Promise<Record<string, ConvertFacts & { readonly bytes?: Uint8Array }>> {
  const results: Record<string, ConvertFacts & { readonly bytes?: Uint8Array }> = {}
  let prepared: Map<string, Plan> | undefined
  const shared: {
    name: string
    plan: Plan
    encoding: Encoding
    format: 'jpeg' | 'png' | 'webp' | 'avif'
  }[] = []
  for (const [name, recipe] of Object.entries(recipes)) {
    const plan = await planPhoto(file.previews?.get(recipe) ?? file, recipe, job)
    if (plan.upload || file.previews) {
      prepared ??= new Map()
      prepared.set(name, plan)
      if (plan.upload?.policy && !plan.upload.policy.shares && !maxWorkingBytes) continue
    }
    const { format } = recipe
    if (
      format &&
      (format === 'jpeg' || format === 'png' || format === 'webp' || format === 'avif') &&
      plan.limit === Infinity &&
      !plan.animated &&
      !recipe.region &&
      !file.codec[sourceFacts]?.normalizeDepth &&
      (!shared.length || shared[0]?.plan.recipe.tolerantDecoding === recipe.tolerantDecoding) &&
      (shared[0]?.plan.frame ?? plan.frame) === plan.frame &&
      (shared[0]?.plan.recipe.dataset ?? 0) === (recipe.dataset ?? 0)
    )
      shared.push({ name, plan, encoding: encodingFor(format, recipe), format })
  }
  // Outputs with the same saved tags share the writer of one format.
  const groups = new Map<string, typeof shared>()
  for (const item of shared) {
    const tags = item.plan.upload?.policy?.shares === 'tags' ? item.format : ''
    const { reader, metadata } = item.plan.file
    const camera = file.previews ? `${reader} ${metadata.width} ${metadata.height}` : ''
    const key = `${keepsDepth(item.plan, item.format)} ${tags} ${camera}`
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  for (const group of groups.values()) {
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
      ...(maxWorkingBytes && { maxWorkingBytes }),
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
      const output = { ...facts(plan, written, metadata), bytes }
      results[name] = plan.upload ? await plan.upload.finish(output, written) : output
    }
  }
  const ordered: typeof results = {}
  for (const [name, recipe] of Object.entries(recipes))
    ordered[name] = results[name] ?? (await convertPhoto(file, recipe, job, prepared?.get(name)))
  return ordered
}

/** The plan of a photo. Its pixels are not decoded. */
export async function explainPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
): Promise<ConvertPlan> {
  let plan: Plan
  if (job.budget && job.prepareUpload) {
    const { prepareUpload, ...bare } = job
    const base = await planPhoto(file, recipe, bare)
    plan =
      recipe.color === 'keep'
        ? base
        : await (await import('./managed-upload.ts')).prepareChecks(base, job)
  } else plan = await planPhoto(file, recipe, job)
  const details = await explainPlan(plan, job)
  const result = details.strategy
    ? details
    : { ...details, strategy: photoStrategy(plan, details.reads.scaleDenominator) }
  return plan.upload ? plan.upload.finish(result) : result
}

async function explainPlan(plan: Plan, job: PhotoJob): Promise<ConvertPlan> {
  const { file, recipe, size, area, animated } = plan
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
  const managed =
    job.budget && (await (await import('./managed.ts')).managedPhoto(plan, job, job.budget, false))
  let explained = managed?.explained
  if (!managed && !animated) {
    const { explainImage } = await import('../explain.ts')
    const image = await openPicture(plan, [first.format], job)
    explained = await explainImage(
      encode(size.resize ? image.resize(size.resize) : image, first, plan),
      plan.signal,
    )
  }
  // A choice that includes PNG may still keep the original depth.
  const bits = storedBits(file.metadata)
  const mayKeepDepth =
    !animated && (fixed ? first.format === 'png' : recipe.accept?.includes('png'))
  if (bits > 8 && (!mayKeepDepth || (fixed && explained))) {
    const kept =
      first.format === 'png' && explained
        ? pixelStorage(explained.precision.outputFormat).bytesPerSample * 8
        : 8
    if (bits > kept) changes.push(precisionLoss(bits, kept))
  }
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
    ...(animated || plan.upload?.policy ? {} : { program: toProgram(finished, plan.file) }),
    exact: !size.resize,
    changes,
    report: [
      `${fixed ? formatName(first.format) : 'The format depends on the pixels'}, ${dimensions(size)} pixels.`,
      sourceLine(plan),
      ...changes.map(({ message }) => message),
      ...programNote(plan),
    ].join('\n'),
  }
  if (!explained)
    return {
      ...result,
      reads,
      memory: { ...memory, wholePicture: animated },
      ...(managed ? { managedMemory: managed.memory, strategy: managed.strategy } : {}),
    }
  const {
    decoderWorkingBytes,
    outputPixelBytes: pixels,
    fullFrameTransform,
  } = explained.memoryEstimate
  return {
    ...result,
    ...(managed ? { managedMemory: managed.memory, strategy: managed.strategy } : {}),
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
