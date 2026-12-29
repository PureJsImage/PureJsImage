import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type { ImageCodec, ImageMetadata } from '../codec.ts'
import { walkJpegMarkers } from '../codecs/jpeg-marker-walk.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../errors.ts'
import { recognizeInputFormat } from '../input-format.ts'
import { imageLimits, inspectionLimits } from '../inspect/limits.ts'
import type { ImageLimits } from '../limits.ts'
import { orderedPixelBlocks, type PixelBlock, type PixelFormat, pixelStorage } from '../pixel.ts'
import { needsMissingTag, sampleReader, sampleTypes } from '../programs/planes.ts'
import type { OutputFormat, PictureFormat } from '../programs/types.ts'
import { MemorySource } from '../source.ts'
import { mimeTypes, type Written } from './encode.ts'
import { exifPosition, heldMetadata } from './metadata.ts'
import { type ConvertRecipe, isPictureFormat } from './recipe.ts'
import type { ConversionCheck } from './types.ts'
import type { Output, Upload } from './upload.ts'

type Name = ConversionCheck['name']

function failed(check: Name, expected: unknown, actual: unknown): never {
  throw new ImageError('VERIFICATION_FAILED', `The finished file failed the "${check}" check.`, {
    details: { check, expected, actual },
  })
}

class Checks {
  readonly list: ConversionCheck[] = []

  add(name: Name, expected: unknown, actual: unknown, ok = expected === actual) {
    if (!ok) failed(name, expected, actual)
    this.list.push({ name, ok: true, expected, actual })
  }

  size(result: Output, width: number, height: number) {
    this.add(
      'size',
      { width: result.width, height: result.height },
      { width, height },
      result.width === width && result.height === height,
    )
  }

  bytes(result: Output, recipe: ConvertRecipe, bytes: number) {
    const { maxBytes, maxBase64Bytes } = recipe
    const base64Bytes = 4 * Math.ceil(bytes / 3)
    this.add(
      'bytes',
      {
        bytes: result.size,
        ...(maxBytes && { maxBytes }),
        ...(maxBase64Bytes && { maxBase64Bytes }),
      },
      { bytes, base64Bytes },
      bytes === result.size &&
        bytes <= (maxBytes ?? Infinity) &&
        base64Bytes <= (maxBase64Bytes ?? Infinity),
    )
  }
}

async function read<T>(
  name: Name,
  expected: unknown,
  signal: AbortSignal | undefined,
  run: () => Promise<T>,
) {
  try {
    throwIfAborted(signal)
    const result = await run()
    throwIfAborted(signal)
    return result
  } catch (error) {
    throwIfAborted(signal)
    if (error instanceof ImageError && error.code === 'VERIFICATION_FAILED') throw error
    failed(name, expected, error instanceof ImageError ? error.code : 'unreadable')
  }
}

// Inspect opacity while consuming each borrowed band. An alpha channel can be entirely opaque.
async function decode(
  codec: ImageCodec,
  source: MemorySource,
  limits: ImageLimits,
  meta: ImageMetadata,
  frames: number,
  options: AbortOptions,
) {
  const { width, height } = meta
  let transparent = false
  let rows = 0
  async function consume(blocks: AsyncIterable<PixelBlock>, format: PixelFormat) {
    const { channels, bytesPerSample } = pixelStorage(format)
    const step = channels * bytesPerSample
    for await (const block of orderedPixelBlocks(blocks, width, height, format, options.signal)) {
      try {
        rows += block.height
        if (transparent || channels !== 4) continue
        for (let y = 0; y < block.height && !transparent; y++) {
          const start = y * block.stride
          for (let p = start + step - 1; p < start + width * step; p += step) {
            if (block.data[p] !== 255 || (bytesPerSample === 2 && block.data[p - 1] !== 255)) {
              transparent = true
              break
            }
          }
        }
      } finally {
        block.release?.()
      }
    }
  }
  if (frames > 1 || ('animation' in meta && meta.animation)) {
    const decoder = await codec.createAnimationDecoder?.(source, limits, options)
    if (!decoder || decoder.width !== width || decoder.height !== height)
      failed('decodes', { width, height }, 'invalid animation canvas')
    let count = 0
    for await (const frame of decoder.frames(options.signal)) {
      await consume(frame.decode(options), decoder.pixelFormat)
      count++
    }
    if (count !== frames) failed('frames', frames, count)
  } else {
    const decoder = await codec.createDecoder?.(source, limits, options)
    if (!decoder || decoder.width !== width || decoder.height !== height)
      failed('decodes', { width, height }, 'invalid decoder dimensions')
    await consume(decoder.decode(options), decoder.pixelFormat)
    if (decoder.damage) failed('decodes', height, 'damaged rows')
  }
  return { rows, transparent }
}

// Check parts outside the pixel stream too. A second image can follow a complete first one.
function extraParts(
  format: PictureFormat,
  bytes: Uint8Array,
  basic: boolean,
  expectedXmp: Uint8Array | undefined,
  options: AbortOptions,
) {
  let found = false
  function packet(data: Uint8Array, prefix: string) {
    if (found || !expectedXmp || String.fromCharCode(...data.subarray(0, prefix.length)) !== prefix)
      return false
    found = sameBytes(expectedXmp, data.subarray(prefix.length))
    return found
  }
  if (format === 'jpeg') {
    for (const { marker, end, payloadOffset } of walkJpegMarkers(bytes, {
      ...options,
      maximumMarkerCount: 65536,
    })) {
      if (marker === 0xd9) return end !== bytes.length || found !== !!expectedXmp
      if (marker === 0xfe) return true
      if (marker < 0xe0 || marker > 0xef) continue
      const part = bytes.subarray(payloadOffset, end)
      if (marker === 0xe0 && part.length === 14 && !part[12] && !part[13]) continue
      if (marker === 0xe1 && basic && part[0] === 69 && part[1] === 120) continue
      if (marker === 0xe1 && packet(part, 'http://ns.adobe.com/xap/1.0/\0')) continue
      if (marker === 0xe2 && String.fromCharCode(...part.subarray(0, 12)) === 'ICC_PROFILE\0')
        continue
      return true
    }
    return true
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  if (format === 'webp') {
    if (view.getUint32(4, true) + 8 !== bytes.length) return true
    let at = 12
    while (at + 8 <= bytes.length) {
      const type = String.fromCharCode(...bytes.subarray(at, at + 4))
      const size = view.getUint32(at + 4, true)
      if (type === 'XMP ') {
        if (!packet(bytes.subarray(at + 8, at + 8 + size), '')) return true
      } else if (!['VP8 ', 'VP8X', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP', 'EXIF'].includes(type))
        return true
      at += 8 + size + (size & 1)
    }
    return at !== bytes.length || found !== !!expectedXmp
  }
  if (format === 'png' || format === 'avif') {
    // A second file can follow the first one. Only the media data may repeat.
    const boxes = new Set<string>()
    let at = format === 'png' ? 8 : 0
    while (at + 8 <= bytes.length) {
      const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
      const size = view.getUint32(at)
      if (format === 'png') {
        if (type === 'IEND')
          return size !== 0 || at + 12 !== bytes.length || found !== !!expectedXmp
        if (
          type === 'iTXt' &&
          !packet(bytes.subarray(at + 8, at + 8 + size), 'XML:com.adobe.xmp\0\0\0\0\0')
        )
          return true
        if (['tEXt', 'zTXt', 'tIME'].includes(type)) return true
        at += 12 + size
      } else {
        if (size < 8 || !['ftyp', 'meta', 'mdat', 'moov'].includes(type)) return true
        if (type !== 'mdat' && boxes.has(type)) return true
        boxes.add(type)
        at += size
      }
    }
    return format === 'png' || at !== bytes.length
  }
  // Skip GIF color tables and image data without materializing the canvas.
  const table = (packed: number) => (packed & 128 ? 6 << (packed & 7) : 0)
  let at = 13 + table(view.getUint8(10))
  while (at < bytes.length) {
    const marker = view.getUint8(at++)
    if (marker === 0x3b) return at !== bytes.length
    if (marker === 0x2c) at += 10 + table(view.getUint8(at + 8))
    else if (marker === 0x21) {
      const label = view.getUint8(at++)
      if (
        label !== 0xf9 &&
        (label !== 0xff ||
          String.fromCharCode(...bytes.subarray(at + 1, at + 12)) !== 'NETSCAPE2.0')
      )
        return true
    } else return true
    while (view.getUint8(at)) at += 1 + view.getUint8(at)
    at++
  }
  return true
}

function sameBytes(a?: Uint8Array, b?: Uint8Array) {
  return a?.length === b?.length && (!a || a.every((v, i) => v === b?.[i]))
}

// The preservation helper refuses XMP in sequences. Read the item table for all AVIFs.
async function avifParts(source: MemorySource, limits: ImageLimits, options: AbortOptions) {
  const { inspectAvifInput } = await import('../codecs/avif-metadata.ts')
  const { meta, color } = await inspectAvifInput(source, limits, options)
  let exif = false
  let xmp = false
  for (const item of meta.items.values()) {
    if (item.type === 'Exif') exif = true
    if (item.type === 'mime') xmp = true
  }
  return { exif, xmp, icc: !!color?.iccBox, position: false }
}

// A basic directory can have camera and credit fields, and a subdirectory with capture time.
function basicDirectory(data: Uint8Array) {
  const bytes = data[0] === 69 ? data.subarray(6) : data
  if (exifPosition(bytes)) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const little = bytes[0] === 73
  const short = (at: number) => view.getUint16(at, little)
  const long = (at: number) => view.getUint32(at, little)
  function allowed(at: number, sub: boolean): boolean {
    const count = short(at)
    const tags = sub ? [0x9003, 0x9011, 0x9291] : [271, 272, 315, 33432]
    if (count > tags.length + 1 || long(at + 2 + 12 * count) !== 0) return false
    for (let i = 0; i < count; i++) {
      const entry = at + 2 + 12 * i
      const tag = short(entry)
      if (!sub && tag === 0x8769) {
        if (!allowed(long(entry + 8), true)) return false
      } else if (!tags.includes(tag) || short(entry + 2) !== 2) return false
    }
    return true
  }
  return short(2) === 42 && allowed(long(4), false)
}

async function policies(
  checks: Checks,
  input: Upload,
  result: Output,
  format: PictureFormat,
  codec: ImageCodec,
  source: MemorySource,
  meta: ImageMetadata,
  bytes: Uint8Array,
  limits: ImageLimits,
  options: AbortOptions,
) {
  const recipe = 'plan' in input ? input.plan.recipe : input.request.recipe
  const metadata = recipe.metadata ?? (result.unchanged ? 'original' : 'none')
  const color =
    result.unchanged && recipe.color !== 'keep' ? 'original' : (result.recipe.color ?? 'srgb')
  if (result.unchanged && 'plan' in input) {
    const original = input.plan.file.source
    if (original.size !== bytes.length) failed('bytes', original.size, bytes.length)
    for (let at = 0; at < bytes.length; at += 65536) {
      const part = bytes.subarray(at, at + 65536)
      if (!sameBytes(part, await original.read(at, part.length, options)))
        failed('bytes', 'original', 'changed')
    }
  }
  if (metadata === 'original' && color === 'original') {
    checks.add('metadata', 'original', 'original')
    checks.add('color', 'original', 'original')
    return
  }
  const held =
    format === 'avif'
      ? await avifParts(source, limits, options)
      : await heldMetadata(codec, source, limits, 0, options.signal)
  if (metadata !== 'original') {
    const basic = metadata === 'basic'
    const expected =
      basic && 'plan' in input
        ? await (await import('./policy.ts')).basicTags(input.plan, () =>
            throwIfAborted(options.signal),
          )
        : undefined
    if (!!held.xmp !== !!expected?.xmp) failed('metadata', metadata, 'XMP')
    if (format === 'avif' && expected?.xmp) {
      const saved = await codec.preservedMetadata?.(source, limits, {
        ...options,
        exif: false,
        icc: false,
        xmp: true,
      })
      if (!sameBytes(expected.xmp, saved?.xmp)) failed('metadata', metadata, 'unexpected XMP')
    }
    if (held.position && !expected?.xmp) failed('metadata', metadata, 'position')
    if (!!held.exif !== !!expected?.exif) failed('metadata', metadata, 'EXIF')
    if (format !== 'gif' && held.exif === undefined) failed('metadata', metadata, 'unknown')
    if (held.exif) {
      if (!basic) failed('metadata', metadata, 'EXIF')
      const saved = await codec.preservedMetadata?.(source, limits, {
        ...options,
        exif: true,
        icc: false,
      })
      if (!saved?.exif || !basicDirectory(saved.exif) || !sameBytes(expected?.exif, saved.exif))
        failed('metadata', metadata, 'unexpected EXIF tags')
    }
    if (extraParts(format, bytes, basic, expected?.xmp, options))
      failed('metadata', metadata, 'extra data')
  }
  checks.add(
    'metadata',
    metadata,
    metadata === 'original' ? 'original' : held.exif || held.xmp ? 'basic' : 'none',
    metadata === 'original' || metadata === 'basic' || !held.exif,
  )
  await read('color', color, options.signal, async () => {
    if (color === 'keep') {
      const selection = { ...options, icc: true, exif: false }
      const file = 'plan' in input ? input.plan.file : undefined
      const original =
        file &&
        (await file.codec.preservedMetadata?.(file.source, imageLimits(file.limits, file.codec), {
          ...selection,
          ...('plan' in input && { frame: input.plan.frame }),
        }))
      const signal = file?.metadata.colorProfile
      const profile =
        original?.icc ??
        (signal?.kind === 'nclx' && signal.primaries === 12 && signal.transferCharacteristics === 13
          ? await (await import('./policy.ts')).displayP3Profile()
          : undefined)
      const output = await codec.preservedMetadata?.(source, limits, selection)
      checks.add('color', 'keep', sameBytes(profile, output?.icc) ? 'keep' : 'different profile')
    } else if (color === 'srgb') {
      const profile = meta.colorProfile
      const other =
        profile?.kind === 'nclx' &&
        (profile.primaries !== 1 || profile.transferCharacteristics !== 13)
      checks.add(
        'color',
        color,
        held.icc || profile?.kind === 'icc' ? 'ICC' : other ? profile : 'srgb',
      )
    } else checks.add('color', 'original', 'original')
  })
}

async function samples(
  input: Upload,
  result: Output,
  bytes: Uint8Array,
  format: Exclude<OutputFormat, PictureFormat>,
  checks: Checks,
  options: AbortOptions,
) {
  const job = 'plan' in input ? input.job : input.request
  const { withInput } = await import('../inspect/inspect.ts')
  const { selectedDataset } = await import('../inspect/selection.ts')
  const { validateRasterBlock } = await import('../scientific/samples.ts')
  const { resolveScientificDescriptorAtResolutionLevel } = await import('../scientific/dataset.ts')
  const name = format === 'ome-zarr' ? 'output.zarr.zip' : `output.${format}`
  await withInput(
    bytes,
    { ...options, name },
    async (session) => {
      const reader = session.inspection.reader?.id.split('/').at(-1)
      const expected = sampleReader(format)
      checks.add(
        'format',
        { format: expected, mimeType: sampleTypes[format] },
        { format: reader, mimeType: result.mimeType },
        reader === expected && result.mimeType === sampleTypes[format],
      )
      const { opened } = session
      if (needsMissingTag(format)) {
        const orientation =
          opened.kind === 'image'
            ? opened.metadata.orientation
            : opened.orientations?.get(opened.document.datasets[0]?.id ?? '')
        checks.add('orientation', 1, orientation ?? 1)
      }
      const dataset = await selectedDataset(session, { ...options, dataset: 0 })
      const descriptor = dataset.descriptor
      const x = format === 'npy' ? 'axis1' : 'x'
      const y = format === 'npy' ? 'axis0' : 'y'
      let total = 0
      let rows = 0
      for (const { level } of descriptor.levels) {
        const { axes } = resolveScientificDescriptorAtResolutionLevel(descriptor, level)
        const width = axes.find((a) => a.id === x)?.length
        const height = axes.find((a) => a.id === y)?.length
        if (!width || !height) failed('size', [result.width, result.height], 'missing spatial axes')
        if (!level) checks.size(result, width, height)
        const rest = axes.filter((a) => a.id !== x && a.id !== y)
        const planes = rest.reduce((n, a) => n * a.length, 1)
        total += height * planes
        for (let p = 0; p < planes; p++) {
          let index = p
          const fixedIndices = rest.map((axis) => {
            const at = index % axis.length
            index = Math.floor(index / axis.length)
            return { axisId: axis.id, index: at }
          })
          let next = 0
          for await (const block of dataset.readPlane({
            ...options,
            displayAxes: [x, y],
            fixedIndices,
            resolutionLevel: level,
          })) {
            try {
              throwIfAborted(options.signal)
              validateRasterBlock(block)
              if (block.x !== 0 || block.y !== next || block.width !== width)
                failed('decodes', { width, y: next }, { width: block.width, y: block.y })
              next += block.height
            } finally {
              block.release?.()
            }
          }
          if (next !== height) failed('decodes', height, next)
          rows += next
        }
      }
      checks.add('decodes', total, rows)
    },
    await job.platform.formats.discover(),
  )
}

/** Extra reader buffers for a fresh baseline JPEG or 8-bit PNG without a profile. Keep the result too. */
export async function verificationBytes(format: OutputFormat, width: number, height: number) {
  if (format === 'png') {
    const { sourceReadSize } = await import('../codecs/png-chunks.ts')
    const { scanlineBlockRows } = await import('../codecs/png-common.ts')
    // The same charges as pngReader for a non-interlaced 8-bit output. MemorySource has no pages.
    const row = width * 4
    return (
      2 * sourceReadSize +
      256 * 1024 +
      256 * 8 +
      2 * (row + 1) +
      2 * row * Math.min(height, scanlineBlockRows)
    )
  }
  if (format !== 'jpeg') return
  const { jpegReader } = await import('../working-memory.ts')
  // Allow all three planes the maximum sampling of the baseline writer.
  const components = Array.from({ length: 3 }, () => ({
    horizontalSampling: 2,
    verticalSampling: 2,
  }))
  let bytes = 0
  jpegReader(
    { width, height, components, storage: 'bands' },
    [{ name: 'verify', scaleDenominator: 1, dcOnly: false }],
    1,
    (_kind, n) => {
      bytes += n
    },
  )
  return bytes
}

/** Reopen the selected output with a built-in reader, independently of any supplied encoder. */
export async function verifyOutput(
  input: Upload,
  result: Output,
  written?: Written,
): Promise<readonly ConversionCheck[]> {
  const job = 'plan' in input ? input.job : input.request
  const recipe = 'plan' in input ? input.plan.recipe : input.request.recipe
  const { signal } = job
  const options = signal ? { signal } : {}
  const { bytes } = result
  if (!bytes) throw invalidInput('To verify the file, collect its bytes without a sink.')
  if ('job' in input && input.job.budget)
    throw unsupportedOperation('Verification has no managed memory bound yet.')
  const checks = new Checks()
  const format =
    result.unchanged && 'plan' in input
      ? recipe.accept?.find((f) => f === input.plan.file.codec.format)
      : result.recipe.format
  if (
    !format ||
    (recipe.format
      ? recipe.format !== format
      : !isPictureFormat(format) || !recipe.accept?.includes(format))
  )
    failed('format', recipe.format ?? recipe.accept, format ?? 'unknown')
  checks.bytes(result, recipe, bytes.length)
  if (!isPictureFormat(format)) {
    await read('decodes', 'all samples', signal, () =>
      samples(input, result, bytes, format, checks, options),
    )
    return checks.list
  }
  const codec = await job.platform.formats.codec(format)
  if (!codec) throw invalidInput(`No reader can verify ${format}.`)
  const source = new MemorySource(bytes)
  const limits = imageLimits(
    'plan' in input ? input.plan.file.limits : inspectionLimits(undefined),
    codec,
  )
  const header = bytes.subarray(0, Math.max(2048, codec.minimumBytes))
  if (header.length < codec.minimumBytes || !codec.detect(header))
    failed('format', format, recognizeInputFormat(header)?.registeredFormat ?? 'unknown')
  const meta = await read('decodes', 'readable header', signal, () =>
    codec.metadata(source, limits, options),
  )
  checks.add(
    'format',
    { format, mimeType: mimeTypes[format] },
    { format: meta.format, mimeType: meta.mimeType },
    meta.format === format &&
      meta.mimeType === mimeTypes[format] &&
      meta.mimeType === result.mimeType,
  )
  checks.size(result, meta.width, meta.height)
  const frames = 'plan' in input && input.plan.animated ? input.plan.frames : 1
  checks.add('frames', frames, meta.frames ?? 1)
  checks.add('orientation', 1, meta.orientation ?? 1)
  const { rows, transparent } = await read('decodes', frames * result.height, signal, () =>
    decode(codec, source, limits, meta, frames, options),
  )
  checks.add('decodes', frames * result.height, rows)
  const opaque = format === 'jpeg' || !!recipe.background
  const alpha = opaque
    ? false
    : format === 'gif' && written?.seen?.partial
      ? undefined
      : written?.seen?.transparent
  checks.add(
    'alpha',
    alpha ?? 'optional',
    transparent,
    alpha === undefined || alpha === transparent,
  )
  await read('metadata', 'readable metadata', signal, () =>
    policies(checks, input, result, format, codec, source, meta, bytes, limits, options),
  )
  return checks.list
}
