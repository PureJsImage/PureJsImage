import type { ImageCodec } from '../codec.ts'
import { vp8AcQuantizers, vp8DcQuantizers } from '../codecs/vp8.ts'
import { webpCodec } from '../codecs/webp.ts'
import { boundedWebpInput, parseWebp } from '../codecs/webp-input.ts'
import { referenceJpegCodecs } from '../decode-scale.ts'
import { trialReservation } from '../encode-trials.ts'
import { invalidInput } from '../errors.ts'
import { explainImage, explainJpegTrials } from '../explain.ts'
import { imageLimits, inspectionLimits } from '../inspect/limits.ts'
import { type ImageLimits, resolveImageLimit, validateInputSize } from '../limits.ts'
import { passBytes } from '../pass-memory.ts'
import type { PixelFormat } from '../pixel.ts'
import { type ImageSource, MemorySource, readExactly } from '../source.ts'
import {
  encoderStorage,
  jpegConversionMemory,
  type WorkingMemoryBuffer,
  type WorkingMemoryPlan,
} from '../working-memory.ts'
import { type Budget, refuse, reserveHeaders, resources, unknownMemory } from './budget.ts'
import { outputCodec, type Picture } from './encode.ts'
import { jpegHeaders, type PhotoBuffers, type PhotoPlanner } from './managed.ts'
import type { PhotoJob, Plan } from './photo.ts'

const outputs = ['output']
type Charge = (kind: WorkingMemoryBuffer['kind'], bytes: number) => void

// Mirror boundedWebpInput without constructing a decoder before admission.
export function webpReaderBytes(w: number, h: number, entropy: boolean, limits: ImageLimits) {
  return (
    1048576 +
    256 * w +
    (entropy
      ? resolveImageLimit(limits, 'maxWebpHuffmanBytes') +
        4 * Math.min(w * h, 1 << 20) +
        24 * Math.ceil(w / 4) * Math.ceil(h / 4) +
        128 * w
      : 0)
  )
}

export async function snapshot(source: ImageSource, limits: unknown) {
  validateInputSize(source.size, imageLimits(inspectionLimits(limits), webpCodec))
  const { size } = source
  const data = new Uint8Array(size)
  for (let at = 0; at < size; at += 262144)
    data.set(await readExactly(source, at, Math.min(size - at, 262144)), at)
  return data
}

export async function webpInput(
  codec: ImageCodec,
  source: ImageSource,
  limits: Plan['file']['limits'],
  budget?: Budget,
): Promise<PhotoPlanner> {
  const reject = (reason: string): PhotoPlanner => {
    if (budget) refuse(unknownMemory(budget, reason))
    return async () => reason
  }
  if (codec !== webpCodec) return reject('Choose the built-in WebP reader.')
  const { size } = source
  const headers = 6 * Math.min(262144, size) + 65536
  if (budget) reserveHeaders(budget, headers + size)
  await budget?.[resources]?.grow(headers + size)
  const data = await snapshot(source, limits)
  const view = new DataView(data.buffer)
  if (size < 12 || view.getUint32(4, true) + 8 !== size)
    throw invalidInput('Pass one complete WebP file.')
  for (let i = 12; i < size; ) {
    if (i + 8 > size) throw invalidInput('Truncated WebP chunk.')
    const type = String.fromCharCode(...data.subarray(i, i + 4))
    if (
      !['VP8 ', 'VP8L', 'VP8X', 'ALPH'].includes(type) ||
      (type === 'VP8X' && (data[i + 8] ?? 0) & ~16)
    )
      return reject('Choose a still WebP without profiles or extra chunks.')
    const length = view.getUint32(i + 4, true)
    i += 8 + length + (length & 1)
  }
  const { width, height, image, alpha } = await parseWebp(data)
  if (!image) throw invalidInput('WebP image bitstream is missing.')
  const planner: PhotoPlanner = async (plan, job, limit) => {
    const bytes =
      size +
      webpReaderBytes(
        width,
        height,
        image.type === 'VP8L' || !!alpha,
        imageLimits(plan.file.limits, codec),
      )
    const reader: ImageCodec = {
      ...codec,
      async createDecoder(_, limits) {
        const input = await boundedWebpInput(data, limits)
        if (input.bytes !== bytes) throw invalidInput('WebP reader changed after planning.')
        return input.decoder
      },
    }
    return raster(
      plan,
      job,
      limit,
      reader,
      [
        { kind: 'headers', bytes: headers, outputs },
        { kind: 'decoder', bytes, outputs },
      ],
      4,
    )
  }
  planner.source = new MemorySource(data)
  return planner
}

// A VP8 macroblock has 384 coefficient positions including Y2 in place of
// luma DC. Each uses at most seven adaptive bits (seven shifts each), one
// sign and a category suffix. For each suffix probability p the smallest
// range is min(1+floor(127p/256),127-floor(127p/256)). A high bit known
// to be zero needs at most one shift. Include the four flush bytes.
function tokenPages(w: number, h: number, quality: number) {
  const q = Math.round(((100 - quality) * 127) / 99)
  const fine = Math.max(0, q - Math.max(1, Math.round(q / 3)))
  const step = Math.min(vp8DcQuantizers[fine] ?? 4, vp8AcQuantizers[fine] ?? 4, 132)
  // A residual is at most 255. forwardDct gives at most 2040.
  // The 16 Walsh positions can reach eight times that before quantization.
  function bits(magnitude: number) {
    let suffix = 0
    let mask = 1
    for (const p of [129, 130, 133, 140, 153, 177, 196, 230, 243, 254, 254]) {
      const split = 1 + ((127 * p) >> 8)
      suffix += magnitude - 67 < mask ? 1 : Math.clz32(128 - split) - 24
      mask *= 2
    }
    return 50 + suffix
  }
  const perBlock =
    368 * bits(Math.ceil(2040 / step)) + 16 * bits(Math.ceil(16320 / Math.min(step * 2, 8)))
  return Math.ceil((Math.ceil(w / 16) * Math.ceil(h / 16) * perBlock + 32) / (8 * 65536))
}

function destination(plan: Plan, budget: Budget, file: number, add: Charge) {
  if (plan.limit < Infinity) add('trials', trialReservation(plan.limit, file))
  else if (budget.destination === 'collect') add('collection', 2 * file)
}

async function webpWriter(
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  format: PixelFormat,
  add: Charge,
) {
  const { size, recipe } = plan
  const { width: w, height: h } = size
  if ((await outputCodec('webp', job.codecs, job.platform)) !== webpCodec)
    return 'Choose the built-in WebP writer.'
  const quality = recipe.quality ?? 80
  const pages = tokenPages(w, h, quality)
  if (w > 16383 || h > 16383 || (!recipe.lossless && pages > 32768))
    return 'Choose a smaller WebP size to fit the token partition.'
  const exact =
    recipe.lossless && (await import('../codecs/webp-lossless-encode.ts')).boundedLosslessWebp
  const lossy = !exact && (await import('../codecs/webp-lossy-encode.ts')).boundedLossyWebp
  function layout(x: number, y: number, f: PixelFormat) {
    if (lossy) return lossy(x, y, f, 4, pages)
    if (exact) return exact(x, y, f, 4)
    throw invalidInput('Missing WebP writer')
  }
  const largest = layout(w, h, format)
  add('encoder', largest.bytes)
  destination(plan, budget, largest.maxFileBytes, add)
  const writer: ImageCodec = {
    ...webpCodec,
    async createEncoder(sink, request) {
      const { width, height, pixelFormat, options } = request
      const q =
        options &&
        typeof options === 'object' &&
        'quality' in options &&
        typeof options.quality === 'number'
          ? options.quality
          : quality
      const trial = layout(width, height, pixelFormat)
      if (width > w || height > h || (!exact && q > quality) || trial.bytes > largest.bytes)
        throw invalidInput('WebP writer changed after planning.')
      let left = largest.maxFileBytes
      return trial.create(
        {
          write(chunk) {
            left -= chunk.length
            if (left < 0) throw invalidInput('WebP file exceeds its reservation.')
            return sink.write(chunk)
          },
          close: () => sink.close(),
          abort: (reason) => sink.abort(reason),
        },
        q,
      )
    },
  }
  return writer
}

export async function jpegWebp(
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  jpeg: Picture,
): Promise<PhotoBuffers | string> {
  const { recipe, limit, signal } = plan
  let buffers: WorkingMemoryBuffer[] = []
  let peak = 0
  function measure(pass: WorkingMemoryPlan) {
    const reader = jpegConversionMemory(pass, jpegHeaders).buffers.filter(
      (b) => b.kind !== 'encoder',
    )
    const bytes = passBytes(reader)
    if (bytes > peak) {
      peak = bytes
      buffers = reader
    }
  }
  const shrink = limit < Infinity && (recipe.fit ?? 'inside') === 'inside'
  const explained = shrink
    ? (await explainJpegTrials(jpeg, limit, signal.signal, measure)).explained
    : await explainImage(jpeg, {
        ...signal,
        destination: 'sink',
        maxWorkingBytes: Number.MAX_SAFE_INTEGER,
      })
  if (!explained.workingMemory) return 'Choose a JPEG with a known reader bound.'
  measure(explained.workingMemory)
  const writer = await webpWriter(plan, job, budget, 'rgb8', (kind, bytes) =>
    buffers.push({ kind, bytes, outputs }),
  )
  if (typeof writer === 'string') return writer
  return { buffers, jpeg, explained, writer }
}

export async function pngWebp(plan: Plan, job: PhotoJob, budget: Budget) {
  const { pngWorkingMemory } = await import('../png-working-memory.ts')
  const { maxBytes, maxBase64Bytes, ...fixed } = plan.recipe
  const checked = await pngWorkingMemory(plan.file, fixed, 'sink')
  if (!checked.buffers || !checked.codec) return checked.reason ?? 'Choose a smaller PNG.'
  const { hasAlpha, colorSpace } = plan.file.metadata
  return raster(
    plan,
    job,
    budget,
    checked.codec,
    checked.buffers.filter((b) => b.kind !== 'filters' && b.kind !== 'queued-rows'),
    hasAlpha ? 4 : colorSpace === 'gray' ? 1 : 3,
  )
}

async function raster(
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  codec: ImageCodec,
  buffers: WorkingMemoryBuffer[],
  channels: number,
): Promise<PhotoBuffers | string> {
  const { recipe, size, file, limit } = plan
  const { width, height, orientation } = file.metadata
  const { width: w, height: h } = size
  if (
    (orientation ?? 1) !== 1 ||
    recipe.fit === 'cover' ||
    recipe.fit === 'contain' ||
    w > width ||
    h > height
  )
    return 'Choose an upright image and inside or fill sizing.'
  const { pngResize, pngWriter, guardPng } = await import('../png-working-memory.ts')
  const shrink = limit < Infinity && (recipe.fit ?? 'inside') === 'inside' && Math.max(w, h) > 32
  if (shrink && w + h > 8192)
    return 'For size trials choose a width and height totaling at most 8192 pixels.'
  let axes = 0
  let peak = 0
  let largest: WorkingMemoryBuffer[] = []
  function measure(x: number, y: number) {
    if (x === width && y === height) return
    const resize: WorkingMemoryBuffer[] = []
    pngResize(width, height, x, y, channels, (kind, bytes) => {
      if (kind === 'filters') axes = Math.max(axes, bytes - (channels === 1 ? 0 : 524288))
      resize.push({ kind, bytes, outputs })
    })
    const cost = passBytes(resize)
    if (cost > peak) {
      peak = cost
      largest = resize
    }
  }
  measure(w, h)
  if (shrink) {
    for (let x = 1; x < w; x++) measure(x, Math.max(1, Math.round((x * h) / w)))
    for (let y = 1; y < h; y++) measure(Math.max(1, Math.round((y * w) / h)), y)
    if (axes) buffers.push({ kind: 'previous-filters', bytes: 16 * axes, outputs: [] })
  }
  buffers.push(...largest)
  const add: Charge = (kind, bytes) => buffers.push({ kind, bytes, outputs })
  if (recipe.format === 'jpeg') {
    const writer = await outputCodec('jpeg', job.codecs, job.platform)
    if (
      !writer.createEncoder ||
      referenceJpegCodecs.get(writer)?.createEncoder !== writer.createEncoder
    )
      return 'Choose the built-in JPEG writer.'
    const storage = encoderStorage({
      width: w,
      height: h,
      options: { quality: recipe.quality ?? 80 },
    })
    add('encoder', storage.scratch)
    destination(plan, budget, storage.file, add)
    return { buffers, codec }
  }
  if (recipe.format === 'png') {
    const { pngCodec } = await import('../codecs/png.ts')
    if ((await outputCodec('png', job.codecs, job.platform)) !== pngCodec || limit < Infinity)
      return 'Choose the built-in PNG writer without a file limit.'
    const { primary, indexed } = pngWriter(w, h, 4, budget.destination, add)
    return {
      buffers,
      codec,
      writer: guardPng(pngCodec, w, h, 'rgba8', budget.destination, primary, indexed),
    }
  }
  if (recipe.format !== 'webp') return 'Choose JPEG, PNG or WebP output.'
  const writer = await webpWriter(
    plan,
    job,
    budget,
    channels === 4 ? 'rgba8' : channels === 3 ? 'rgb8' : 'gray8',
    add,
  )
  if (typeof writer === 'string') return writer
  return {
    buffers,
    codec:
      codec.format === 'webp' && codec.createDecoder
        ? { ...writer, createDecoder: codec.createDecoder }
        : codec,
    writer,
  }
}
