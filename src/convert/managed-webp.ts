import type { EncodeRequest, ImageCodec } from '../codec.ts'
import { referenceJpegCodecs } from '../decode-scale.ts'
import { trialReservation } from '../encode-trials.ts'
import { invalidInput } from '../errors.ts'
import { explainImage, explainJpegTrials } from '../explain.ts'
import { imageLimits, inspectionLimits } from '../inspect/limits.ts'
import { type ImageLimits, resolveImageLimit, validateInputSize } from '../limits.ts'
import { passBytes } from '../pass-memory.ts'
import type { PixelFormat } from '../pixel.ts'
import type { ImageSink } from '../sink.ts'
import { type ImageSource, MemorySource, readExactly } from '../source.ts'
import {
  encoderStorage,
  jpegConversionMemory,
  type WorkingMemoryBuffer,
  type WorkingMemoryPlan,
} from '../working-memory.ts'
import { type Budget, refuse, reserveHeaders, resources } from './budget.ts'
import { outputCodec, type Picture } from './encode.ts'
import { jpegHeaders, type PhotoBuffers, type PhotoPlanner } from './managed.ts'
import type { PhotoJob, Plan } from './photo.ts'
import { fillColor } from './recipe.ts'

const outputs = ['output']
const reference = async () => (await import('../codecs/webp.ts')).webpCodec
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
  validateInputSize(source.size, imageLimits(inspectionLimits(limits), await reference()))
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
    if (budget) refuse(budget, reason)
    return async () => reason
  }
  if (codec !== (await reference())) return reject('Choose the built-in WebP reader.')
  const { size } = source
  // Only the signature and the final short read enter the outer cache.
  // Full 256 KiB reads bypass it. Allow the final page during its copy.
  let headers = 3 * Math.min(262144, size) + 65536
  if (budget) reserveHeaders(budget, headers + size)
  // Only a read-only queue inspection can borrow the caller's bytes.
  // Execution always makes its own snapshot after admission.
  const borrowed = budget?.[resources]?.probeBytes
  const copy = borrowed ? 0 : size
  await budget?.[resources]?.grow(headers + copy)
  const data = borrowed ?? (await snapshot(source, limits))
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (size < 12 || view.getUint32(4, true) + 8 !== size)
    throw invalidInput('Pass one complete WebP file.')
  let tagged = false
  let profile = 0
  for (let i = 12; i < size; ) {
    if (i + 8 > size) throw invalidInput('Truncated WebP chunk.')
    const type = String.fromCharCode(...data.subarray(i, i + 4))
    if (type === 'ICCP') {
      tagged = true
      profile = Math.max(profile, view.getUint32(i + 4, true))
    } else if (type === 'EXIF' || type === 'XMP ') tagged = true
    else if (
      !['VP8 ', 'VP8L', 'VP8X', 'ALPH'].includes(type) ||
      (type === 'VP8X' && (data[i + 8] ?? 0) & ~60)
    )
      return reject(
        'Animated WebP and extra chunks have no bound. Use a still WebP or omit the memory limit.',
      )
    const length = view.getUint32(i + 4, true)
    i += 8 + length + (length & 1)
  }
  // The ICC bytes are views of the snapshot. The pinned transform
  // and a second metadata pass each need a grid, curves and color cache.
  if (profile) {
    headers += 4 * Math.min(profile, size) + 524288
    if (budget) reserveHeaders(budget, headers + size)
    await budget?.[resources]?.grow(headers + copy)
  }
  const { boundedWebpInput, parseWebp } = await import('../codecs/webp-input.ts')
  const { width, height, image, alpha, colorTransform } = await parseWebp(data)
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
      async createDecoder(_, limits, options) {
        const input = await boundedWebpInput(tagged ? pixelFile(data) : data, limits)
        if (input.bytes > bytes) throw invalidInput('WebP reader changed after planning.')
        if (!colorTransform || options?.preserveIcc) return input.decoder
        const { ColorManagedDecoder } = await import('../codecs/webp-icc.ts')
        return new ColorManagedDecoder(input.decoder, colorTransform)
      },
    }
    return raster(
      plan,
      job,
      limit,
      reader,
      [
        { kind: 'headers', bytes: headers, outputs },
        { kind: 'decoder', bytes: bytes + (tagged ? size : 0), outputs },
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
async function tokenPages(w: number, h: number, quality: number) {
  const { vp8AcQuantizers, vp8DcQuantizers } = await import('../codecs/vp8.ts')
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
  else if (budget.destination === 'collect')
    add('collection', plan.recipe.format === 'webp' ? file : 2 * file)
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
  const webpCodec = await reference()
  if ((await outputCodec('webp', job.codecs, job.platform)) !== webpCodec)
    return 'Choose the built-in WebP writer.'
  const quality = recipe.quality ?? 80
  const pages = await tokenPages(w, h, quality)
  if (w > 16383 || h > 16383 || (!recipe.lossless && pages > 32768))
    return 'Choose a smaller WebP size to fit the token partition.'
  const exact =
    recipe.lossless && (await import('../codecs/webp-lossless-encode.ts')).boundedLosslessWebp
  const lossy = !exact && (await import('../codecs/webp-lossy-encode.ts')).boundedLossyWebp
  function layout(x: number, y: number, f: PixelFormat) {
    if (lossy)
      return lossy(
        x,
        y,
        f,
        4,
        pages,
        recipe.fit === 'contain' && recipe.background === 'transparent',
      )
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
      let left = largest.maxFileBytes + (recipe.metadata === 'basic' ? 32768 : 0)
      if (request.metadata?.icc) left += request.metadata.icc.length + 28
      const checked: ImageSink = {
        write(chunk) {
          left -= chunk.length
          if (left < 0) throw invalidInput('WebP file exceeds its reservation.')
          return sink.write(chunk)
        },
        close: () => sink.close(),
        abort: (reason) => sink.abort(reason),
      }
      if (!request.metadata?.icc && !request.metadata?.exif && !request.metadata?.xmp)
        return trial.create(checked, q)
      const tagged = withTags(checked, request, !!exact)
      const encoder = trial.create(tagged.sink, q)
      return {
        write: (block) => encoder.write(block),
        async finish() {
          await encoder.finish()
          await tagged.finish()
        },
        abort: async (reason) => encoder.abort?.(reason),
      }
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

// A region uses the ordinary executor so it makes exactly the same
// choices about block alignment, chroma sampling and crop pushdown.
// Charge full-resolution MCU rows and coefficients even for aligned crops.
export async function jpegRegion(plan: Plan, job: PhotoJob, budget: Budget) {
  const { codec, source, limits, metadata } = plan.file
  const create = codec.createDecoder
  const reference = referenceJpegCodecs.get(codec)
  if (
    !create ||
    reference?.createDecoder !== create ||
    reference.createEncoder !== codec.createEncoder
  )
    return 'Use the built-in JPEG reader and writer for a region.'
  const { jpegWorkingFrame } = await import('../decode-scale.ts')
  const { WorkingFrame, jpegReader } = await import('../working-memory.ts')
  const layout = new WorkingFrame()
  const inspection = { ...plan.signal, [jpegWorkingFrame]: layout }
  await create.call(codec, source, imageLimits(limits, codec), inspection)
  layout.inspectOnly = false
  const buffers: WorkingMemoryBuffer[] = [{ kind: 'headers', bytes: jpegHeaders, outputs }]
  jpegReader(layout.frame, [{ name: 'output', scaleDenominator: 1 }], 1, (kind, bytes) =>
    buffers.push({ kind, bytes, outputs }),
  )
  // The full-size coefficient charge covers both chroma layouts.
  const guard: import('../decode-scale.ts').JpegFrameCheck = {
    inspectOnly: false,
    checkProfile: (bytes) => layout.checkProfile(bytes),
    check: (frame) => layout.check({ ...frame, matchChroma: false }),
  }
  const reader: ImageCodec = {
    ...codec,
    async metadata() {
      return metadata
    },
    async createDecoder(input, bounds, options) {
      const checked = { ...options, [jpegWorkingFrame]: guard }
      return create.call(codec, input, bounds, checked)
    },
  }
  return raster(plan, job, budget, reader, buffers, 3)
}

export async function pngRaster(plan: Plan, job: PhotoJob, budget: Budget) {
  const { pngWorkingMemory } = await import('../png-working-memory.ts')
  const { maxBytes, maxBase64Bytes, ...fixed } = plan.recipe
  // Ask for the reader only. The writer can change at every size.
  const checked = await pngWorkingMemory(plan.file, fixed, 'reader')
  if (!checked.buffers || !checked.codec) return checked.reason ?? 'Choose a smaller PNG.'
  const { hasAlpha, colorSpace } = plan.file.metadata
  return raster(
    plan,
    job,
    budget,
    checked.codec,
    checked.buffers,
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
  const { recipe, size, limit } = plan
  const { width, height } = plan.area
  const { width: w, height: h } = size
  if (recipe.fit !== 'contain' && (w > width || h > height))
    return 'Enlargement has no bound. Choose inside sizing.'
  const { pngResize, pngWriter, guardPng } = await import('../png-working-memory.ts')
  const shrink = limit < Infinity && (recipe.fit ?? 'inside') === 'inside' && Math.max(w, h) > 32
  if (shrink && w + h > 8192)
    return 'For size trials choose a width and height totaling at most 8192 pixels.'
  const deep = plan.file.codec.format === 'png' && plan.file.metadata.bitDepth === 16
  let axes = 0
  let peak = 0
  let largest: WorkingMemoryBuffer[] = []
  const gray = channels === 1 && size.resize?.fit !== 'contain'
  const rgba = size.resize?.background === 'transparent'
  const pngChannels = gray ? 1 : rgba || (channels === 4 && !fillColor(recipe)) ? 4 : 3
  const pngFormat = `${gray ? 'gray' : pngChannels === 4 ? 'rgba' : 'rgb'}${deep ? 16 : 8}`
  const pngTrials = recipe.format === 'png' && limit < Infinity
  let pngFile = 0
  function measure(x: number, y: number) {
    const resize: WorkingMemoryBuffer[] = []
    // A smaller PNG can become eligible for an opaque trial even if
    // the first one was too large. Price each reachable writer.
    if (pngTrials)
      pngWriter(
        x,
        y,
        pngChannels,
        'collect',
        (kind, bytes) => {
          if (kind === 'collection') pngFile = Math.max(pngFile, bytes / 2)
          else resize.push({ kind, bytes, outputs })
        },
        deep,
      )
    pngResize(plan.area, plan.geometry.orientation, x, y, channels, deep, recipe, (kind, bytes) => {
      if (kind === 'filters') axes = Math.max(axes, bytes - (deep || channels === 1 ? 0 : 524288))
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
    if ((await outputCodec('png', job.codecs, job.platform)) !== pngCodec)
      return 'Choose the built-in PNG writer.'
    if (pngTrials) {
      destination(plan, budget, pngFile, add)
      const writer: ImageCodec = {
        ...pngCodec,
        async createEncoder(sink, request) {
          const { width: x, height: y } = request
          if (x > w || y > h) throw invalidInput('PNG trial exceeds the planned size.')
          const { primary, indexed } = pngWriter(x, y, pngChannels, 'sink', () => {}, deep)
          const guarded = guardPng(pngCodec, x, y, pngFormat, 'sink', primary, indexed)
          if (!guarded.createEncoder) throw invalidInput('Missing PNG writer')
          return guarded.createEncoder(sink, request)
        },
      }
      return {
        buffers,
        codec:
          codec.format === 'png' && writer.createEncoder
            ? { ...codec, createEncoder: writer.createEncoder }
            : codec,
        writer,
      }
    }
    const { primary, indexed } = pngWriter(w, h, pngChannels, budget.destination, add, deep)
    return {
      buffers,
      codec,
      writer: guardPng(pngCodec, w, h, pngFormat, budget.destination, primary, indexed),
    }
  }
  if (recipe.format !== 'webp') return 'Choose JPEG, PNG or WebP output.'
  const writer = await webpWriter(
    plan,
    job,
    budget,
    rgba || channels === 4
      ? 'rgba8'
      : channels === 3 || size.resize?.fit === 'contain'
        ? 'rgb8'
        : 'gray8',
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

// Retain the original RIFF for policy and description. Only the decoder
// sees a file with the ICC, EXIF and XMP chunks removed.
function pixelFile(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let offset = 12
  let copy: Uint8Array | undefined
  for (let i = 12; i < data.length; ) {
    const length = view.getUint32(i + 4, true)
    const end = i + 8 + length + (length & 1)
    const tag = view.getUint32(i)
    if (tag === 0x49434350 || tag === 0x45584946 || tag === 0x584d5020) copy ??= data.slice()
    else {
      if (copy) copy.set(data.subarray(i, end), offset)
      offset += end - i
    }
    i = end
  }
  if (!copy) return data
  if (view.getUint32(12) === 0x56503858) copy[20] = (data[20] ?? 0) & 16
  new DataView(copy.buffer).setUint32(4, offset - 8, true)
  return copy.subarray(0, offset)
}

export async function verificationCodec(): Promise<ImageCodec> {
  const { boundedWebpInput } = await import('../codecs/webp-input.ts')
  return {
    ...(await reference()),
    async createDecoder(source, limits) {
      const data = await readExactly(source, 0, source.size)
      return (await boundedWebpInput(pixelFile(data), limits)).decoder
    },
  }
}

// The bounded encoders finish their arithmetic coding before writing.
// Add VP8X once and append the two small tags after the final pixel chunk.
function withTags(sink: ImageSink, request: EncodeRequest, exact: boolean) {
  const { metadata, width, height, pixelFormat } = request
  const chunks: Uint8Array[] = []
  let extra = 0
  function append(type: number, data?: Uint8Array) {
    if (!data) return
    const chunk = new Uint8Array(8 + data.length + (data.length & 1))
    const view = new DataView(chunk.buffer)
    view.setUint32(0, type)
    view.setUint32(4, data.length, true)
    chunk.set(data, 8)
    chunks.push(chunk)
    extra += chunk.length
  }
  // ICCP precedes the image. EXIF and XMP follow it.
  append(0x49434350, metadata?.icc)
  const profile = chunks.pop()
  append(0x45584946, metadata?.exif)
  append(0x584d5020, metadata?.xmp)
  let first = true
  return {
    sink: {
      ...sink,
      async write(bytes: Uint8Array) {
        if (!first) return sink.write(bytes)
        first = false
        const extended = bytes[12] === 86 && bytes[15] === 88
        const head = new Uint8Array(30)
        head.set(bytes.subarray(0, extended ? 30 : 12))
        const view = new DataView(head.buffer)
        view.setUint32(4, view.getUint32(4, true) + extra + (extended ? 0 : 18), true)
        view.setUint32(12, 0x56503858)
        view.setUint32(16, 10, true)
        head[20] =
          (extended || (exact && pixelFormat === 'rgba8') ? 16 : 0) |
          (profile ? 32 : 0) |
          (metadata?.exif ? 8 : 0) |
          (metadata?.xmp ? 4 : 0)
        for (let i = 0; i < 3; i++) {
          head[24 + i] = (width - 1) >>> (8 * i)
          head[27 + i] = (height - 1) >>> (8 * i)
        }
        await sink.write(head)
        if (profile) await sink.write(profile)
        const rest = bytes.subarray(extended ? 30 : 12)
        if (rest.length) await sink.write(rest)
      },
    },
    async finish() {
      for (const chunk of chunks) await sink.write(chunk)
    },
  }
}

// The bounded encoders never reuse a written page. Keep those views
// until the file is complete. Only the final contiguous copy is extra.
export function webpCollection() {
  const pages: Uint8Array[] = []
  const sink: ImageSink = {
    async write(chunk) {
      pages.push(chunk)
    },
    async close() {},
    async abort() {
      pages.length = 0
    },
  }
  return {
    sink,
    finish(length: number) {
      const bytes = new Uint8Array(length)
      let at = 0
      for (const page of pages) {
        bytes.set(page, at)
        at += page.length
      }
      pages.length = 0
      return bytes
    },
  }
}
