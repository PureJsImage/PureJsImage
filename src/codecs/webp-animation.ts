import { throwIfAborted } from '../abort.ts'
import type {
  AnimationEncodeRequest,
  DecodeRequest,
  ImageAnimationDecoder,
  ImageAnimationEncoder,
  ImageAnimationFrame,
  ImageEncoder,
} from '../codec.ts'
import { invalidInput } from '../errors.ts'
import { clearPadding, fillAlpha } from '../execution-plan-contract.ts'
import {
  type ImageLimitOptions,
  type ImageLimits,
  resolveLimits,
  validateAnimationPixels,
  validateImageDimensions,
  validateInputSize,
} from '../limits.ts'
import type { PixelBlock } from '../pixel.ts'
import { type ImageSink, Uint8ArraySink } from '../sink.ts'
import { animationPlayCount, canvasBlocks, canvasRegion, RgbaFrameStager } from './rgba-frame.ts'
import {
  createWebpBitstreamDecoder,
  createWebpEncoder,
  type ParsedWebp,
  parseWebp,
  type WebpAcceleration,
} from './webp.ts'

import {
  rejectProfile,
  WebpCompositor,
  type WebpFrameDescriptor,
  webpFrames,
} from './webp-frame-input.ts'

export {
  decodeWebpAnimationFrame,
  WebpCompositor,
  type WebpFrameDescriptor,
  webpFrames,
} from './webp-frame-input.ts'

class WebpAnimationDecoder implements ImageAnimationDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat = 'rgba8' as const
  readonly loopIncludesFirstPlay = true
  readonly frameCount: number
  readonly loop: number
  readonly #data: Uint8Array
  readonly #parsed: ParsedWebp
  readonly #frames: readonly WebpFrameDescriptor[] | undefined
  readonly #limits: ImageLimits
  readonly #accelerations: readonly WebpAcceleration[] | undefined

  constructor(
    data: Uint8Array,
    parsed: ParsedWebp,
    limits: ImageLimits,
    accelerations?: readonly WebpAcceleration[],
  ) {
    this.width = parsed.width
    this.height = parsed.height
    this.#data = data
    this.#parsed = parsed
    this.#limits = limits
    this.#accelerations = accelerations
    this.#frames = parsed.animated ? webpFrames(data, parsed) : undefined
    this.frameCount = this.#frames?.length ?? 1
    this.loop = parsed.animated ? parsed.loop : 0
  }

  async *frames(signal?: AbortSignal): AsyncGenerator<ImageAnimationFrame> {
    const width = this.width
    const height = this.height
    const frames = this.#frames
    if (!frames) {
      // A still WebP is a one-frame animation.
      const image = this.#parsed.image
      if (!image) throw invalidInput('WebP image bitstream is missing')
      let decoder = await createWebpBitstreamDecoder(
        this.#data,
        image,
        this.#parsed.alpha,
        this.#limits,
        this.#accelerations,
      )
      if (this.#parsed.colorTransform) {
        const { ColorManagedDecoder } = await import('./webp-icc.ts')
        decoder = new ColorManagedDecoder(decoder, this.#parsed.colorTransform)
      }
      const still = decoder
      yield { index: 0, durationMs: 0, decode: (request) => still.decode(request) }
      return
    }
    const compositor = new WebpCompositor(
      this.#data,
      width,
      height,
      frames,
      this.#limits,
      this.#accelerations,
    )
    for (let index = 0; index < frames.length; index += 1) {
      throwIfAborted(signal)
      const frame = await compositor.drawNext(signal)
      const canvas = compositor.canvas
      yield {
        index,
        durationMs: frame.durationMs,
        decode: (request?: DecodeRequest) =>
          canvasBlocks(
            canvas,
            width,
            canvasRegion(width, height, request, 'WebP'),
            request?.signal ?? signal,
          ),
      }
    }
  }
}

export const decodeWebpAnimation = async (
  data: Uint8Array,
  limits: ImageLimits,
  accelerations?: readonly WebpAcceleration[],
): Promise<ImageAnimationDecoder> => {
  const parsed = await parseWebp(data)
  validateImageDimensions(parsed.width, parsed.height, parsed.frames, limits)
  validateAnimationPixels(parsed.width, parsed.height, parsed.frames, limits)
  if (parsed.animated) rejectProfile(parsed)
  return new WebpAnimationDecoder(data, parsed, limits, accelerations)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export interface WebpAnimationSettings {
  /** Keep unchanged pixels opaque inside the changed rectangle. */
  readonly opaque?: boolean
  /** Settings for each frame's still encoder. */
  readonly frame: Readonly<Record<string, unknown>>
  /** Total plays including the first. Zero repeats forever. */
  readonly loop: number
}

export const webpAnimationSettings = (options: unknown, sourceLoop = 0): WebpAnimationSettings => {
  if (!isRecord(options)) throw invalidInput('WebP encoder options must be an object')
  const loop = options.loop ?? sourceLoop
  if (typeof loop !== 'number' || !Number.isInteger(loop) || loop < 0 || loop > 65_535) {
    throw invalidInput('WebP loop must be an integer from 0 to 65535')
  }
  const frame: Record<string, unknown> = {}
  for (const key of ['lossless', 'quality', 'effort', 'nearLossless', 'lowMemory'] as const) {
    if (options[key] !== undefined) frame[key] = options[key]
  }
  if (clearPadding in options) Object.assign(frame, { [clearPadding]: true })
  return { frame, loop }
}

const writeUint24 = (target: Uint8Array, offset: number, value: number): void => {
  target[offset] = value & 0xff
  target[offset + 1] = (value >>> 8) & 0xff
  target[offset + 2] = (value >>> 16) & 0xff
}

const writeUint32 = (target: Uint8Array, offset: number, value: number): void => {
  writeUint24(target, offset, value)
  target[offset + 3] = (value >>> 24) & 0xff
}

const chunkBytes = (type: string, payload: Uint8Array): Uint8Array => {
  const output = new Uint8Array(8 + payload.byteLength + (payload.byteLength & 1))
  for (let index = 0; index < 4; index += 1) output[index] = type.charCodeAt(index)
  writeUint32(output, 4, payload.byteLength)
  output.set(payload, 8)
  return output
}

async function* rectBlocks(
  data: Uint8Array,
  width: number,
  height: number,
): AsyncGenerator<PixelBlock> {
  const stride = width * 4
  for (let y = 0; y < height; y += 64) {
    const rows = Math.min(64, height - y)
    yield {
      x: 0,
      y,
      width,
      height: rows,
      stride,
      format: 'rgba8',
      data: data.subarray(y * stride, (y + rows) * stride),
    }
  }
}

// Compare only opaque colors. A skipped change must stay within the
// tolerance of the last color sent, even over a long sequence.
const closeColor = (a: Uint8Array, b: Uint8Array, j: number, tolerance: number) =>
  a[j + 3] === 255 &&
  b[j + 3] === 255 &&
  Math.abs((a[j] ?? 0) - (b[j] ?? 0)) <= tolerance &&
  Math.abs((a[j + 1] ?? 0) - (b[j + 1] ?? 0)) <= tolerance &&
  Math.abs((a[j + 2] ?? 0) - (b[j + 2] ?? 0)) <= tolerance

// A few changes over a detailed background can cost much more as whole
// blocks. Count the edges a mask would hide in every eighth row.
const preferPixelMask = (
  current: Uint32Array,
  before: Uint32Array,
  width: number,
  start: number,
  w: number,
  h: number,
  changes: number,
): boolean => {
  let edges = 0
  let color: number | undefined
  let solid = true
  for (let y = 0; y < h; y += 8) {
    const row = start + y * width
    for (let i = row; i < row + w; i++) {
      if (current[i] !== before[i]) {
        color ??= current[i]
        if (current[i] !== color) solid = false
      } else if (i > row && current[i] !== current[i - 1] && ++edges > changes) return true
    }
  }
  // The pixel mask leaves just two colors for a solid update.
  return solid
}

// VP8 codes 16 by 16 macroblocks. Keep the background of a changed
// block so the encoder need not code a separate edge around each pixel.
// A partly covered pixel would blend twice, so leave it clear.
const lossyBlocks = (
  current: Uint32Array,
  before: Uint32Array,
  frame: Uint8Array,
  width: number,
  start: number,
  w: number,
  h: number,
): boolean => {
  let alpha = false
  for (let y = 0; y < h; y += 16) {
    const bottom = Math.min(y + 16, h)
    for (let x = 0; x < w; x += 16) {
      const right = Math.min(x + 16, w)
      let changed = false
      for (let row = y; row < bottom && !changed; row++) {
        const pos = start + row * width
        for (let i = pos + x; i < pos + right; i++) {
          if (current[i] !== before[i]) {
            changed = true
            break
          }
        }
      }
      for (let row = y; row < bottom; row++) {
        const pos = start + row * width
        if (!changed) {
          before.fill(0, pos + x, pos + right)
          alpha = true
          continue
        }
        for (let i = pos + x; i < pos + right; i++) {
          if (frame[i * 4 + 3] === 255) before[i] = current[i] ?? 0
          else {
            before[i] = 0
            alpha = true
          }
        }
      }
    }
  }
  for (let y = 0; y < h; y++) {
    const pos = start + y * width
    before.copyWithin(y * w, pos, pos + w)
  }
  return alpha
}

const chunkSize = (parts: Uint8Array[]) => parts.reduce((sum, part) => sum + part.length, 0)

const encodeRectangle = async (
  region: Uint8Array,
  width: number,
  height: number,
  options: Readonly<Record<string, unknown>>,
  opaque = false,
) => {
  const output = new Uint8ArraySink()
  const encoder = await createWebpEncoder(output, {
    width,
    height,
    pixelFormat: 'rgba8',
    options,
  })
  for await (const block of rectBlocks(region, width, height)) await encoder.write(block)
  await encoder.finish()
  const still = output.toUint8Array()
  const { image, alpha: mask } = await parseWebp(still)
  if (!image) throw invalidInput('WebP frame encoder wrote no bitstream')
  const parts: Uint8Array[] = []
  if (mask) parts.push(chunkBytes('ALPH', still.subarray(mask.offset, mask.offset + mask.length)))
  const payload = still.subarray(image.offset, image.offset + image.length)
  // The still encoder saw RGBA rows. Clear its VP8L alpha hint for filled frames.
  if (opaque && image.type === 'VP8L') payload[4] = Number(payload[4]) & 0xef
  parts.push(chunkBytes(image.type, payload))
  return parts
}

/**
 * Writes an animated WebP. Each frame encodes the rectangle that changed since the previous
 * frame, at even offsets. Blend opaque changes and replace rectangles with alpha changes.
 * Lossy frames may repeat opaque pixels inside a changed block. Encoded frames are
 * held until the end because the RIFF header states the file size first.
 */
export class WebpAnimationWriter {
  readonly #sink: Pick<ImageSink, 'write'>
  readonly #width: number
  readonly #height: number
  readonly #settings: WebpAnimationSettings
  readonly #encoded: Uint8Array[] = []
  #previous: Uint8Array | undefined
  #spare: Uint8Array | undefined
  #alpha = false
  #frames = 0

  constructor(
    sink: Pick<ImageSink, 'write'>,
    width: number,
    height: number,
    settings: WebpAnimationSettings,
  ) {
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > 16_384 ||
      height > 16_384
    ) {
      throw invalidInput(`Animated WebP dimensions ${width}x${height} must be from 1 to 16384`)
    }
    this.#sink = sink
    this.#width = width
    this.#height = height
    this.#settings = settings
  }

  /** A canvas-sized RGBA8 buffer for the next frame. It may reuse an earlier frame's buffer. */
  frameBuffer(): Uint8Array {
    const buffer = this.#spare ?? new Uint8Array(this.#width * this.#height * 4)
    this.#spare = undefined
    return buffer
  }

  /** Takes ownership of a full-canvas RGBA8 frame from `frameBuffer()`. */
  async addFrame(frame: Uint8Array, durationMs: number): Promise<void> {
    const width = this.#width
    const height = this.#height
    if (frame.byteLength !== width * height * 4) {
      throw invalidInput('WebP frame does not match the canvas size')
    }
    if (!Number.isFinite(durationMs) || durationMs < 0) {
      throw invalidInput('WebP frame duration must be a non-negative number')
    }
    const previous = this.#previous
    const current = new Uint32Array(frame.buffer, frame.byteOffset, width * height)
    const before = previous
      ? new Uint32Array(previous.buffer, previous.byteOffset, width * height)
      : undefined

    // The rectangle of changed pixels, and whether every changed pixel is opaque.
    let left = 0
    let top = 0
    let right = width - 1
    let bottom = height - 1
    let opaque = true
    const options = this.#settings.frame
    const quality = typeof options.quality === 'number' ? options.quality : 80
    const tolerance = options.lossless === true ? 0 : Math.min(4, Math.floor((100 - quality) / 5))
    let changes = 0
    let runs = 0
    if (before && previous) {
      // Sparse motion over a gray background can have many small changes
      // from palette rounding. Measure first so fades and dense updates
      // keep their original colors. Only then rescan the changed rectangle.
      let trim = false
      for (;;) {
        const x0 = left
        const x1 = right
        const y0 = top
        const y1 = bottom
        left = width
        top = height
        right = -1
        bottom = -1
        changes = 0
        runs = 0
        let lastChange = -2
        let noise = 0
        for (let y = y0; y <= y1; y++) {
          let index = y * width + x0
          for (let x = x0; x <= x1; x++, index++) {
            if (current[index] === before[index]) continue
            const j = index * 4
            if (trim) {
              if (closeColor(frame, previous, j, tolerance)) {
                // Keep the reference at the last color sent.
                current[index] = before[index] ?? 0
                continue
              }
            } else if (
              tolerance &&
              frame[j] === frame[j + 1] &&
              frame[j] === frame[j + 2] &&
              closeColor(frame, previous, j, tolerance)
            )
              noise++
            changes++
            if (index !== lastChange + 1) runs++
            lastChange = index
            if (x < left) left = x
            if (x > right) right = x
            if (y < top) top = y
            bottom = y
            if (frame[j + 3] !== 255) opaque = false
          }
        }
        const pixels = (right - left + 1) * (bottom - top + 1)
        if (
          trim ||
          !opaque ||
          changes === 0 ||
          pixels < 4096 ||
          3 * changes >= pixels ||
          4 * noise < changes ||
          8 * noise > 7 * changes
        )
          break
        trim = true
      }
      if (right < 0) {
        // Nothing changed: a blended, fully transparent 2x2 frame keeps the canvas.
        left = 0
        top = 0
        right = Math.min(1, width - 1)
        bottom = Math.min(1, height - 1)
      }
    } else {
      for (let index = 3; index < frame.byteLength; index += 4) {
        if ((frame[index] ?? 0) !== 255) {
          opaque = false
          break
        }
      }
    }
    // Frame offsets are stored halved.
    left &= ~1
    top &= ~1
    const rectWidth = right - left + 1
    const rectHeight = bottom - top + 1
    const area = rectWidth * rectHeight
    const start = top * width + left
    // A simple mask already compresses well. A nearly full update seldom needs a mask at all.
    const complex = runs > rectHeight && area >= 1024
    const blocks = this.#settings.frame.lossless !== true && complex
    let blend =
      before !== undefined && opaque && !this.#settings.opaque && !(complex && changes > area * 0.9)

    // Reuse the old canvas for the rectangle. Its destination always starts
    // at or before the pixel being compared, so unread pixels stay intact.
    const region = previous ?? frame
    let alpha = !opaque
    if (
      before &&
      blend &&
      blocks &&
      !preferPixelMask(current, before, width, start, rectWidth, rectHeight, changes)
    ) {
      alpha = lossyBlocks(current, before, frame, width, start, rectWidth, rectHeight)
    } else if (before) {
      for (let y = 0; y < rectHeight; y += 1) {
        let index = (top + y) * width + left
        const target = y * rectWidth
        if (!blend) {
          before.set(current.subarray(index, index + rectWidth), target)
          if (!alpha) {
            for (let x = 0; x < rectWidth; x++) {
              if (frame[(index + x) * 4 + 3] !== 255) {
                alpha = true
                break
              }
            }
          }
          continue
        }
        for (let x = 0; x < rectWidth; x++, index++) {
          const color = current[index] ?? 0
          if (color === before[index]) {
            before[target + x] = 0
            alpha = true
          } else before[target + x] = color
        }
      }
    }
    let parts = await encodeRectangle(region, rectWidth, rectHeight, options, this.#settings.opaque)
    const small = before && changes > 0 && area <= 1024 && options.lossless !== true
    // A small palette can be cheaper than a VP8 frame and its alpha plane.
    if (small && area <= 512 && !options.lowMemory) {
      const exact = await encodeRectangle(
        region,
        rectWidth,
        rectHeight,
        { lossless: true, effort: 1 },
        this.#settings.opaque,
      )
      if (chunkSize(exact) < chunkSize(parts)) parts = exact
    }
    if (small && blend && alpha) {
      // The mask and the edges around its holes can cost more than the background.
      // Reuse the mask buffer now that we have its compressed bytes.
      for (let y = 0; y < rectHeight; y++) {
        const pos = start + y * width
        before.set(current.subarray(pos, pos + rectWidth), y * rectWidth)
      }
      const full = await encodeRectangle(region, rectWidth, rectHeight, options)
      if (full.length === 1 && chunkSize(full) < chunkSize(parts)) {
        parts = full
        blend = false
        alpha = false
      }
    }
    this.#alpha ||= alpha

    const payloadLength = 16 + chunkSize(parts)
    const anmf = new Uint8Array(8 + payloadLength)
    anmf.set([0x41, 0x4e, 0x4d, 0x46], 0)
    writeUint32(anmf, 4, payloadLength)
    writeUint24(anmf, 8, left / 2)
    writeUint24(anmf, 11, top / 2)
    writeUint24(anmf, 14, rectWidth - 1)
    writeUint24(anmf, 17, rectHeight - 1)
    writeUint24(anmf, 20, Math.min(0xff_ffff, Math.round(durationMs)))
    anmf[23] = blend ? 0 : 2
    let offset = 24
    for (const part of parts) {
      anmf.set(part, offset)
      offset += part.byteLength
    }
    this.#encoded.push(anmf)
    this.#spare = previous
    this.#previous = frame
    this.#frames += 1
  }

  async finish(): Promise<void> {
    if (this.#frames === 0) throw invalidInput('WebP output must contain a frame')
    let bodyLength = 4 + 18 + 14
    for (const frame of this.#encoded) bodyLength += frame.byteLength
    const header = new Uint8Array(12 + 18 + 14)
    header.set([0x52, 0x49, 0x46, 0x46], 0)
    writeUint32(header, 4, bodyLength)
    header.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58], 8)
    writeUint32(header, 16, 10)
    header[20] = 0x02 | (this.#alpha ? 0x10 : 0)
    writeUint24(header, 24, this.#width - 1)
    writeUint24(header, 27, this.#height - 1)
    header.set([0x41, 0x4e, 0x49, 0x4d], 30)
    writeUint32(header, 34, 6)
    // Background color 0 (transparent), then the loop count.
    header[42] = this.#settings.loop & 0xff
    header[43] = this.#settings.loop >>> 8
    await this.#sink.write(header)
    for (const frame of this.#encoded) await this.#sink.write(frame)
    this.#encoded.length = 0
  }
}

class WebpFrameEncoder implements ImageEncoder {
  readonly #writer: WebpAnimationWriter
  readonly #stager: RgbaFrameStager
  readonly #frame: Uint8Array
  readonly #durationMs: number
  readonly #done: () => void
  #finished = false

  constructor(
    writer: WebpAnimationWriter,
    stager: RgbaFrameStager,
    durationMs: number,
    done: () => void,
  ) {
    this.#writer = writer
    this.#stager = stager
    this.#frame = writer.frameBuffer()
    this.#durationMs = durationMs
    this.#done = done
  }

  async write(block: PixelBlock): Promise<void> {
    if (this.#finished) throw new Error('Cannot write to a finished WebP frame')
    this.#stager.write(block, this.#frame)
  }

  async finish(): Promise<void> {
    if (this.#finished) throw new Error('WebP frame is already finished')
    this.#finished = true
    if (!this.#stager.complete) throw invalidInput('WebP frame did not receive every row')
    this.#stager.reset()
    this.#done()
    await this.#writer.addFrame(this.#frame, this.#durationMs)
  }

  async abort(): Promise<void> {
    this.#finished = true
  }
}

class WebpAnimationEncoder implements ImageAnimationEncoder {
  readonly #writer: WebpAnimationWriter
  readonly #stager: RgbaFrameStager
  #open = false
  #finished = false

  constructor(writer: WebpAnimationWriter, stager: RgbaFrameStager) {
    this.#writer = writer
    this.#stager = stager
  }

  async frame(options: { readonly durationMs: number }): Promise<ImageEncoder> {
    if (this.#finished) throw new Error('WebP animation is already finished')
    if (this.#open) throw new Error('Finish the current WebP frame before starting another')
    this.#open = true
    return new WebpFrameEncoder(this.#writer, this.#stager, options.durationMs, () => {
      this.#open = false
    })
  }

  async finish(): Promise<void> {
    if (this.#finished) throw new Error('WebP animation is already finished')
    if (this.#open) throw invalidInput('The last WebP frame was not finished')
    this.#finished = true
    await this.#writer.finish()
  }

  async abort(): Promise<void> {
    this.#finished = true
  }
}

export const createWebpAnimationEncoder = async (
  sink: ImageSink,
  request: AnimationEncodeRequest,
): Promise<ImageAnimationEncoder> => {
  const settings = webpAnimationSettings(request.options, animationPlayCount(request))
  const writer = new WebpAnimationWriter(sink, request.width, request.height, {
    ...settings,
    opaque: fillAlpha in request,
  })
  return new WebpAnimationEncoder(
    writer,
    new RgbaFrameStager(request.width, request.height, request.pixelFormat),
  )
}

export interface WebpAnimationFrame {
  readonly index: number
  readonly durationMs: number
  readonly width: number
  readonly height: number
  /** Composited RGBA8 canvas as a viewer shows it. Valid until the next frame is requested. */
  readonly data: Uint8Array
}

export interface WebpAnimation {
  readonly width: number
  readonly height: number
  readonly frameCount: number
  /** Total plays including the first. Zero repeats forever. */
  readonly loop: number
  frames(signal?: AbortSignal): AsyncIterable<WebpAnimationFrame>
}

export interface OpenWebpAnimationOptions {
  readonly limits?: ImageLimitOptions
}

/** Opens animated WebP bytes for frame-by-frame decoding. One canvas is reused for every frame. */
export const openWebpAnimation = async (
  bytes: Uint8Array,
  options: Readonly<OpenWebpAnimationOptions> = {},
): Promise<WebpAnimation> => {
  const limits = resolveLimits(options.limits)
  validateInputSize(bytes.byteLength, limits)
  const parsed = await parseWebp(bytes)
  validateImageDimensions(parsed.width, parsed.height, parsed.frames, limits)
  if (!parsed.animated) throw invalidInput('WebP is not animated')
  validateAnimationPixels(parsed.width, parsed.height, parsed.frames, limits)
  rejectProfile(parsed)
  const frames = webpFrames(bytes, parsed)
  return {
    width: parsed.width,
    height: parsed.height,
    frameCount: frames.length,
    loop: parsed.loop,
    async *frames(signal?: AbortSignal): AsyncGenerator<WebpAnimationFrame> {
      const compositor = new WebpCompositor(bytes, parsed.width, parsed.height, frames, limits)
      for (let index = 0; index < frames.length; index += 1) {
        throwIfAborted(signal)
        const frame = await compositor.drawNext(signal)
        yield {
          index,
          durationMs: frame.durationMs,
          width: parsed.width,
          height: parsed.height,
          data: compositor.canvas,
        }
      }
    },
  }
}

export interface WebpAnimationInputFrame {
  /** Full-canvas RGBA8 pixels. */
  readonly data: Uint8Array
  readonly durationMs: number
}

export interface EncodeWebpAnimationOptions {
  readonly width: number
  readonly height: number
  /** Lossless VP8L frames. Defaults to lossy VP8 frames. */
  readonly lossless?: boolean
  /** Limit lossy YUV storage for each frame to 144 rows. */
  readonly lowMemory?: boolean
  /** Lossy quality from 1 to 100. Defaults to 80. */
  readonly quality?: number
  /** Search effort 0–6, 4 by default. Lower is faster, 6 writes the smallest files. */
  readonly effort?: number
  /** Total plays including the first. Zero repeats forever. Defaults to 0. */
  readonly loop?: number
  readonly signal?: AbortSignal
}

/** Animated WebP output. Encoded frames are held until the end, then written in one pass. */
export async function* encodeWebpAnimation(
  frames: AsyncIterable<WebpAnimationInputFrame> | Iterable<WebpAnimationInputFrame>,
  options: Readonly<EncodeWebpAnimationOptions>,
): AsyncGenerator<Uint8Array> {
  const settings = webpAnimationSettings(options)
  const chunks: Uint8Array[] = []
  const writer = new WebpAnimationWriter(
    { write: async (chunk) => void chunks.push(chunk) },
    options.width,
    options.height,
    settings,
  )
  const expected = options.width * options.height * 4
  let count = 0
  for await (const frame of frames) {
    throwIfAborted(options.signal)
    if (frame.data.byteLength !== expected) {
      throw invalidInput(`WebP frame ${count} must hold ${expected} RGBA8 bytes`)
    }
    const buffer = writer.frameBuffer()
    buffer.set(frame.data)
    await writer.addFrame(buffer, frame.durationMs)
    count += 1
  }
  await writer.finish()
  yield* chunks.splice(0)
}
