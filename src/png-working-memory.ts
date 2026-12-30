import type { ImageCodec } from './codec.ts'
import { MAX_ICC_PROFILE_BYTES } from './codecs/icc-limits.ts'
import { pngCodec } from './codecs/png.ts'
import { PngChunkBudget, readChunkHeader, sourceReadSize } from './codecs/png-chunks.ts'
import { decodeBlockRows, scanlineBlockRows } from './codecs/png-common.ts'
import { parsePng } from './codecs/png-metadata.ts'
import type { PhotoFile } from './convert/photo.ts'
import type { ConvertRecipe } from './convert/recipe.ts'
import { outputSize } from './convert/size.ts'
import { referenceJpegCodecs } from './decode-scale.ts'
import { ImageError, invalidInput } from './errors.ts'
import { photoGeometry } from './inspect/geometry.ts'
import { imageLimits } from './inspect/limits.ts'
import { passBytes } from './pass-memory.ts'
import { boxShrinkFactor, resizePlan } from './resize.ts'
import { readExactly } from './source.ts'
import type { WorkingMemoryBuffer } from './working-memory.ts'

const KiB = 1024

/**
 * Before metadata(), pass the open source, codec and a header reservation callback.
 * After metadata(), pass the photo and recipe. Use the returned codec for this job only.
 */
export async function pngWorkingMemory(
  ...args:
    | [input: Pick<PhotoFile, 'source' | 'codec'>, reserveHeaders: (bytes: number) => void]
    | [
        file: PhotoFile,
        recipe: ConvertRecipe,
        destination: 'sink' | 'collect' | 'reader',
        writer?: ImageCodec,
      ]
) {
  const { source } = args[0]
  if (
    args[0].codec !== pngCodec ||
    (args.length !== 2 &&
      args[1].format !== 'png' &&
      args[1].format !== 'jpeg' &&
      args[1].format !== 'webp')
  )
    return { reason: 'Choose the built-in PNG reader and PNG output.' }

  // Four source pages, a replacement, a crossing read and small header and color tables.
  const pages = 6 * Math.min(source.size, 256 * KiB + 12)
  const probe = pages + 64 * KiB
  if (args.length === 2) args[1](probe)
  const ihdr = Uint8Array.from(await readExactly(source, 0, 33))
  const rowsInFile = new DataView(ihdr.buffer, ihdr.byteOffset).getUint32(20)
  // convert also reads text after IDAT when checking the file for location data.
  // Walk headers only. Do not inflate profiles or read any image data for the estimate.
  let packet = 0
  let profile = 0
  const chunks = new PngChunkBudget(rowsInFile)
  for (let offset = 33; offset + 12 <= source.size; ) {
    const { type, length, end } = await readChunkHeader(source, offset)
    if (type === 'acTL') return { reason: 'Animated PNG needs frame storage. Use a still PNG.' }
    if (type === 'iCCP') profile = Math.max(profile, length)
    if (type === 'IDAT') chunks.addData(length)
    else {
      chunks.addOther()
      if (['eXIf', 'iTXt', 'tEXt', 'cHRM', 'sRGB', 'cICP'].includes(type))
        packet = Math.max(packet, length)
    }
    if (type === 'IEND') break
    offset = end
  }

  if (ihdr[24] === 16 && (ihdr[25] === 0 || ihdr[25] === 4))
    return {
      reason:
        '16-bit gray PNG uses a data reader without a memory bound. Use limits.maxPixels without the memory limit.',
    }
  const missing =
    typeof DecompressionStream !== 'function'
      ? 'DecompressionStream'
      : typeof CompressionStream !== 'function'
        ? 'CompressionStream'
        : undefined
  if (missing)
    return {
      missing,
      reason: `Provide ${missing}. The PNG bound requires runtime compression streams.`,
    }
  // A deflate match gives up to 258 bytes for at least two bits. Include
  // the pinned profile and a second parse during metadata inspection.
  // Each can retain the inflated bytes and a doubled 16-bit grid. Allow
  // another copy during assembly, plus transfer curves and the color cache.
  const inflated = Math.min(MAX_ICC_PROFILE_BYTES, 1032 * profile)
  const icc = profile ? 4 * profile + 8 * inflated + 512 * KiB : 0
  const headers = probe + 3 * packet + sourceReadSize + icc
  if (args.length === 2) {
    args[1](headers)
    return { reason: undefined }
  }
  const [file, recipe, destination] = args
  const webp = recipe.format === 'webp'
  const jpeg = recipe.format === 'jpeg'
  const writer = args[3]
  if (
    jpeg &&
    (!writer?.createEncoder ||
      referenceJpegCodecs.get(writer)?.createEncoder !== writer.createEncoder)
  )
    return { reason: 'Choose the built-in JPEG writer.' }
  const { metadata } = file
  if (recipe.maxBytes !== undefined || recipe.maxBase64Bytes !== undefined)
    return {
      reason:
        'A file size limit can require several PNG encodes. Leave out maxBytes and maxBase64Bytes.',
    }
  const header = await parsePng(source, imageLimits(file.limits, pngCodec), 'decode')
  const { width, height, hasAlpha, colorType } = header
  if (
    header.interlace !== ihdr[28] ||
    header.bitDepth !== ihdr[24] ||
    colorType !== ihdr[25] ||
    header.animation ||
    (header.iccProfile && header.iccProfile.length > inflated) ||
    width !== metadata.width ||
    height !== metadata.height ||
    hasAlpha !== metadata.hasAlpha
  )
    throw invalidInput('PNG header changed during memory planning')
  const geometry = photoGeometry(metadata)
  const area = recipe.region ?? geometry
  const size = outputSize(area, recipe, '#ffffff')
  const w = size.width
  const h = size.height
  if (recipe.fit !== 'contain' && (w > area.width || h > area.height))
    return {
      reason: 'PNG enlargement has no bound. Choose inside sizing.',
    }

  const buffers: WorkingMemoryBuffer[] = []
  const add = (kind: WorkingMemoryBuffer['kind'], bytes: number) => {
    buffers.push({ kind, bytes, outputs: ['output'] })
  }
  add('headers', headers)
  const { format, channels } = pngReader(header, pages, add)
  const reader: ImageCodec = {
    ...pngCodec,
    async metadata() {
      return metadata
    },
    async createDecoder(input, limits, options) {
      const { createPngDecoder } = await import('./codecs/png-decode.ts')
      return createPngDecoder(input, limits, options, undefined, undefined, header)
    },
  }
  if (destination === 'reader') return { buffers, codec: reader, requiredBytes: passBytes(buffers) }
  pngResize(area, geometry.orientation, w, h, channels, header.bitDepth === 16, recipe, add)
  if (webp) return { buffers, codec: reader, requiredBytes: passBytes(buffers) }
  if (jpeg) {
    // The JPEG encoder fills transparent samples as it copies a row into its MCU strip.
    const { jpegWriter } = await import('./working-memory.ts')
    const { defaultQuality } = await import('./convert/recipe.ts')
    const quality = recipe.quality ?? defaultQuality.jpeg ?? 80
    jpegWriter(
      {
        name: 'output',
        width: w,
        height: h,
        options: { quality },
        collect: destination === 'collect',
      },
      add,
    )
    return {
      requiredBytes: passBytes(buffers),
      buffers,
      codec: reader,
      reason: 'The PNG bound excludes memory inside runtime decompression.',
    }
  }
  const clear = recipe.background === 'transparent'
  const padded = size.resize?.fit === 'contain'
  const rgba = clear && padded
  const rgb = (!clear && recipe.background && hasAlpha) || (padded && channels === 1)
  const { primary, indexed } = pngWriter(
    w,
    h,
    rgba ? 4 : rgb ? 3 : channels,
    destination,
    add,
    header.bitDepth === 16,
  )
  const requiredBytes = buffers.reduce((sum, item) => sum + item.bytes, 0)
  if (!Number.isSafeInteger(requiredBytes))
    return { reason: 'The PNG memory bound exceeds the safe integer range.' }

  const codec = guardPng(
    reader,
    w,
    h,
    rgba || rgb ? `${rgba ? 'rgba' : 'rgb'}${header.bitDepth === 16 ? 16 : 8}` : format,
    destination,
    primary,
    indexed,
  )
  return {
    requiredBytes,
    buffers,
    codec,
    reason: 'The PNG bound excludes memory inside runtime compression streams.',
  }
}

type Charge = (kind: WorkingMemoryBuffer['kind'], bytes: number) => void

export function guardPng(
  reader: ImageCodec,
  w: number,
  h: number,
  format: string,
  destination: 'sink' | 'collect',
  primary: number,
  indexed: number,
) {
  const codec: ImageCodec = {
    ...reader,
    async createEncoder(sink, request) {
      const { runtime } = request
      if (
        !runtime ||
        !pngCodec.createEncoder ||
        request.width !== w ||
        request.height !== h ||
        request.pixelFormat !== format
      )
        throw invalidInput('PNG output changed after memory planning')
      // A 257th color releases the staged prefix. Gray writes its header immediately.
      let bytesWritten = 0
      const output =
        destination === 'collect'
          ? sink
          : {
              write(chunk: Uint8Array) {
                bytesWritten += chunk.byteLength
                return sink.write(chunk)
              },
              close: () => sink.close(),
              abort: (reason: unknown) => sink.abort(reason),
            }
      return pngCodec.createEncoder(output, {
        ...request,
        runtime: {
          ...runtime,
          createDeflateEncoder(options, write, blockBytes, batch, framed) {
            const allowed = blockBytes ? primary : indexed
            let left = allowed
            const guard = (send: typeof write) => (chunk: Uint8Array) => {
              // A large native page can cross a 16 KiB IDAT boundary.
              const parts = send === framed ? 1 + Math.ceil(chunk.length / (16 * KiB)) : 1
              left -= chunk.length + 12 * parts
              if (left < 0)
                throw new ImageError(
                  'LIMIT_EXCEEDED',
                  'Compressed PNG data exceeds its memory reservation',
                  {
                    details: { stage: 'encode', unit: 'bytes', allowed, bytesWritten },
                  },
                )
              return send(chunk)
            }
            return runtime.createDeflateEncoder(
              options,
              guard(write),
              blockBytes,
              batch,
              framed && guard(framed),
            )
          },
        },
      })
    },
  }
  return codec
}

export function pngReader(
  header: Awaited<ReturnType<typeof parsePng>>,
  pages: number,
  add: Charge,
) {
  // Inner read cache, IDAT snapshot, two compressed inputs and the Paeth table.
  add('decoder', pages + 2 * sourceReadSize + 256 * KiB)
  // Packed gray and palette indices expand once, into the decoded band.
  const { width, height, colorType, hasAlpha } = header
  const gray = colorType === 0 && !hasAlpha
  const deep = header.bitDepth === 16
  const format = `${hasAlpha ? 'rgba' : gray ? 'gray' : 'rgb'}${deep ? 16 : 8}`
  const channels = hasAlpha ? 4 : gray ? 1 : 3
  const row = width * channels * (deep ? 2 : 1)
  // Native RGB matrix conversion builds three input curves and nine
  // scaled curves. The profile charge already covers a second grid.
  if (deep && header.colorSignal.kind !== 'unspecified' && header.colorSignal.kind !== 'srgb')
    add('decoder', 12 * 65536 * 4 + 256 * KiB)
  const samples = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1
  const stored = Math.ceil((width * samples * header.bitDepth) / 8)
  // PLTE, tRNS and the packed color table have at most 256 entries each.
  const palette = colorType === 3 ? 256 * (3 + 1 + 4) : 0
  // Adam7 keeps the even rows packed until the last pass supplies the
  // odd rows. Its output bands always use up to 32 rows, even for wide images.
  const retained = header.interlace ? stored * Math.ceil(height / 2) + 2 * (stored + 1) : 0
  const rows = header.interlace ? scanlineBlockRows : decodeBlockRows(row)
  add('decode-bands', retained + palette + 2 * (stored + 1) + 2 * row * Math.min(height, rows))

  return { format, channels }
}

export function pngResize(
  area: { width: number; height: number },
  orientation: number,
  w: number,
  h: number,
  samples: number,
  deep: boolean,
  recipe: ConvertRecipe,
  add: Charge,
) {
  let { width, height } = area
  const channels = samples * (deep ? 2 : 1)
  const clear = recipe.fit === 'contain' && recipe.background === 'transparent'
  if (deep && recipe.format !== 'png')
    add('queued-rows', 2 * w * (clear ? 4 : samples) * Math.min(h, scanlineBlockRows))
  // A decoder without region support passes a band through cropPixelBlocks.
  if (recipe.region) add('queued-rows', (orientation >= 5 ? height : width) * channels * 32)
  if (
    samples === 4 &&
    recipe.background &&
    recipe.background !== 'transparent' &&
    recipe.format !== 'jpeg'
  )
    add('queued-rows', 2 * w * 3 * (deep ? 2 : 1) * Math.min(h, scanlineBlockRows))
  const canvas = recipe.fit === 'cover' || recipe.fit === 'contain'
  const turnWidth = canvas ? width : w
  const turnHeight = canvas ? height : h
  // The executor moves an inside or fill resize before the turn.
  // Orientation 2 mirrors one band. Other turns keep a store, a strip
  // of at most 512 KiB (or one wide row) and two output bands.
  if (orientation === 2) add('orientation', turnWidth * channels * 32)
  if (orientation > 2) {
    const row = (orientation >= 5 ? turnHeight : turnWidth) * channels
    add(
      'orientation',
      turnWidth * turnHeight * channels + Math.max(row, 512 * KiB) + 2 * turnWidth * channels * 32,
    )
    if (!canvas && orientation >= 5) {
      ;[width, height] = [height, width]
      ;[w, h] = [h, w]
    }
  }
  if (width === w && height === h) return
  const gray = channels === 1
  // Cover crops a larger grid. Contain filters a smaller grid before
  // padding. Charge the entire canvas for the output bands.
  const { scaledWidth, scaledHeight } = canvas
    ? resizePlan(width, height, { width: w, height: h, fit: recipe.fit, withoutEnlargement: true })
    : { scaledWidth: w, scaledHeight: h }
  const sw = deep ? width : width / boxShrinkFactor(width, scaledWidth, 'lanczos3')
  const sh = deep ? height : height / boxShrinkFactor(height, scaledHeight, 'lanczos3')
  const box = sw !== width || sh !== height
  const block = Math.min(scanlineBlockRows, h)
  const stride = w * (clear ? (deep ? 8 : 4) : gray && recipe.fit === 'contain' ? 3 : channels)
  // Box sums and two bands, followed by Lanczos3 indices, weights and a ring of float rows.
  let rows = box ? sw * channels * (8 + 2 * Math.min(sh, scanlineBlockRows)) : 0
  if (canvas || sw !== w || sh !== h) {
    const x = Math.min(sw, Math.ceil((6 * sw) / scaledWidth) + 2)
    const y = Math.min(sh, Math.ceil((6 * sh) / scaledHeight) + 2)
    const axes = (w + h + 2) * 4 + (w * x + h * y) * 12
    // Paired horizontal weights, group bounds and two change markers per 32 columns.
    const pairs = gray || deep ? 0 : 512 * KiB
    add('filters', axes + pairs + 16 * Math.ceil(w / 32))
    rows += sh + y * 4 + (y + 1) * stride * 4 + sw * channels + 2 * stride * block
  }
  add('queued-rows', rows)
}

export function pngWriter(
  w: number,
  h: number,
  channels: number,
  destination: 'sink' | 'collect',
  add: Charge,
  deep = false,
) {
  const staged = !deep && channels !== 1
  const hasAlpha = !deep && channels === 4
  const block = Math.min(scanlineBlockRows, h)
  const stride = w * channels * (deep ? 2 : 1)
  // These are enforced reservations. A runtime can emit more bytes or more chunks
  // than zlib would, even for the same filtered rows. Include each IDAT wrapper.
  const reserve = (bytes: number) => Math.ceil((bytes * 9) / 8) + 16 * KiB
  const primary = reserve((stride + 1) * h)
  const indexed = staged ? reserve((w + 1) * h) : 0
  const opaque =
    hasAlpha && w >= 128 && w <= 2048 && h >= scanlineBlockRows && w * h <= 4 * 1024 * 1024
  // Previous row, filtered band, overlapping writes and copies, palette tables,
  // pending and blank index rows, and both candidates until the size comparison.
  const indices = staged ? 4 * (w + 1) * scanlineBlockRows : 0
  const scratch = stride + 3 * (stride + 1) * block + indices + 32 * KiB
  const trial = opaque ? 3 * (3 * w + 1) * block + 64 * KiB : 0
  add('encoder', scratch + trial + (staged ? primary + indexed : 0))
  // The smaller file wins. The collector holds its chunks while joining them.
  if (destination === 'collect') add('collection', 2 * (primary + 2048))
  return { primary, indexed }
}
