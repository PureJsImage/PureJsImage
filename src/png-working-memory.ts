import type { ImageCodec } from './codec.ts'
import { pngCodec } from './codecs/png.ts'
import { PngChunkBudget, readChunkHeader, sourceReadSize } from './codecs/png-chunks.ts'
import { decodeBlockRows, scanlineBlockRows } from './codecs/png-common.ts'
import { parsePng } from './codecs/png-metadata.ts'
import type { PhotoFile } from './convert/photo.ts'
import type { ConvertRecipe } from './convert/recipe.ts'
import { outputSize } from './convert/size.ts'
import { invalidInput, limitExceeded } from './errors.ts'
import { imageLimits } from './inspect/limits.ts'
import { boxShrinkFactor } from './resize.ts'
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
    | [file: PhotoFile, recipe: ConvertRecipe, destination: 'sink' | 'collect']
) {
  const { source } = args[0]
  if (args[0].codec !== pngCodec || (args.length === 3 && args[1].format !== 'png'))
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
  const chunks = new PngChunkBudget(rowsInFile)
  for (let offset = 33; offset + 12 <= source.size; ) {
    const { type, length, end } = await readChunkHeader(source, offset)
    if (type === 'acTL') return { reason: 'Animated PNG needs frame storage.' }
    if (type === 'iCCP') return { reason: 'PNG profile conversion needs additional memory.' }
    if (type === 'IDAT') chunks.addData(length)
    else {
      chunks.addOther()
      if (['eXIf', 'iTXt', 'tEXt', 'cHRM', 'sRGB', 'cICP'].includes(type))
        packet = Math.max(packet, length)
    }
    if (type === 'IEND') break
    offset = end
  }

  if (ihdr[28]) return { reason: 'Interlaced PNG retains rows between passes.' }
  if (ihdr[25] === 3) return { reason: 'Palette PNG needs a separate expansion bound.' }
  if (ihdr[24] !== 8) return { reason: 'The PNG bound covers 8-bit samples only.' }
  if (ihdr[25] !== 2 && ihdr[25] !== 6) return { reason: 'Choose an RGB or RGBA PNG.' }
  if (typeof DecompressionStream !== 'function' || typeof CompressionStream !== 'function')
    return { reason: 'The PNG bound requires runtime compression streams.' }
  const headers = probe + 3 * packet + sourceReadSize
  if (args.length === 2) {
    args[1](headers)
    return { reason: undefined }
  }
  const [file, recipe, destination] = args
  const { metadata } = file
  if ((metadata.orientation ?? 1) !== 1 || recipe.region || recipe.background)
    return { reason: 'The PNG bound covers a resize without rotation, cropping or a background.' }
  if (recipe.maxBytes !== undefined || recipe.maxBase64Bytes !== undefined)
    return { reason: 'A file size limit can require several PNG encodes.' }
  const header = await parsePng(source, imageLimits(file.limits, pngCodec), 'decode')
  const { width, height, hasAlpha, colorType } = header
  if (
    header.interlace ||
    header.bitDepth !== 8 ||
    colorType !== ihdr[25] ||
    header.animation ||
    header.iccProfile ||
    width !== metadata.width ||
    height !== metadata.height ||
    hasAlpha !== metadata.hasAlpha
  )
    throw invalidInput('PNG header changed during memory planning')
  const size = outputSize(metadata, recipe, '#ffffff')
  const w = size.width
  const h = size.height
  if (
    !size.resize ||
    w > width ||
    h > height ||
    (w === width && h === height) ||
    recipe.fit === 'cover' ||
    recipe.fit === 'contain'
  )
    return { reason: 'Choose a smaller PNG with inside or fill sizing.' }

  const buffers: WorkingMemoryBuffer[] = []
  const add = (kind: WorkingMemoryBuffer['kind'], bytes: number) => {
    buffers.push({ kind, bytes, outputs: ['output'] })
  }
  add('headers', headers)
  // Inner read cache, IDAT snapshot, two compressed inputs and the Paeth table.
  add('decoder', pages + 2 * sourceReadSize + 256 * KiB)
  const channels = hasAlpha ? 4 : 3
  const row = width * channels
  const stored = width * (colorType === 2 ? 3 : 4)
  add('decode-bands', 2 * (stored + 1) + 2 * row * Math.min(height, decodeBlockRows(row)))

  const sw = width / boxShrinkFactor(width, w, 'lanczos3')
  const sh = height / boxShrinkFactor(height, h, 'lanczos3')
  const box = sw !== width || sh !== height
  const block = Math.min(scanlineBlockRows, h)
  const stride = w * channels
  // Box sums and two bands, followed by Lanczos3 indices, weights and a ring of float rows.
  let rows = box ? sw * channels * (8 + 2 * Math.min(sh, scanlineBlockRows)) : 0
  if (sw !== w || sh !== h) {
    const x = Math.min(sw, Math.ceil((6 * sw) / w) + 2)
    const y = Math.min(sh, Math.ceil((6 * sh) / h) + 2)
    const axes = (w + h + 2) * 4 + (w * x + h * y) * 12
    // Paired horizontal weights, group bounds and two change markers per 32 columns.
    add('filters', axes + 512 * KiB + 16 * Math.ceil(w / 32))
    rows += sh + y * 4 + (y + 1) * stride * 4 + sw * channels + 2 * stride * block
  }
  add('queued-rows', rows)

  // These are enforced reservations. A runtime can emit more bytes or more chunks
  // than zlib would, even for the same filtered rows. Include each IDAT wrapper.
  const reserve = (bytes: number) => Math.ceil((bytes * 9) / 8) + 16 * KiB
  const primary = reserve((stride + 1) * h)
  const indexed = reserve((w + 1) * h)
  const opaque =
    hasAlpha && w >= 128 && w <= 2048 && h >= scanlineBlockRows && w * h <= 4 * 1024 * 1024
  // Previous row, filtered band, overlapping writes and copies, palette tables,
  // pending and blank index rows, and both candidates until the size comparison.
  const scratch = stride + 3 * (stride + 1) * block + 4 * (w + 1) * scanlineBlockRows + 32 * KiB
  const trial = opaque ? 3 * (3 * w + 1) * block + 64 * KiB : 0
  add('encoder', scratch + trial + primary + indexed)
  // The smaller file wins. The collector holds its chunks while joining them.
  if (destination === 'collect') add('collection', 2 * (primary + 2048))
  if (!Number.isSafeInteger(buffers.reduce((sum, item) => sum + item.bytes, 0)))
    return { reason: 'The PNG memory bound exceeds the safe integer range.' }

  const codec: ImageCodec = {
    ...pngCodec,
    async metadata() {
      return metadata
    },
    async createDecoder(input, limits, options) {
      const { createPngDecoder } = await import('./codecs/png-decode.ts')
      return createPngDecoder(input, limits, options, undefined, undefined, header)
    },
    async createEncoder(sink, request) {
      const { runtime } = request
      if (
        !runtime ||
        !pngCodec.createEncoder ||
        request.width !== w ||
        request.height !== h ||
        request.pixelFormat !== (hasAlpha ? 'rgba8' : 'rgb8')
      )
        throw invalidInput('PNG output changed after memory planning')
      return pngCodec.createEncoder(sink, {
        ...request,
        runtime: {
          ...runtime,
          createDeflateEncoder(options, write, blockBytes, batch, framed) {
            let left = blockBytes ? primary : indexed
            const guard = (send: typeof write) => async (chunk: Uint8Array) => {
              // A large native page can cross a 16 KiB IDAT boundary.
              const parts = send === framed ? 1 + Math.ceil(chunk.length / (16 * KiB)) : 1
              left -= chunk.length + 12 * parts
              if (left < 0)
                throw limitExceeded('Compressed PNG data exceeds its memory reservation')
              await send(chunk)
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
  return {
    buffers,
    codec,
    reason: 'The PNG bound excludes memory inside runtime compression streams.',
  }
}
