import { applyRgbIcc } from '../../codecs/icc.ts'
import {
  ccittGroup3Steps,
  ccittGroup4Steps,
  ccittModifiedHuffmanSteps,
} from '../../compression/ccitt.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { resolveLimits } from '../../limits.ts'
import { MemorySource } from '../../source.ts'
import { inTurns } from '../../turns.ts'
import { paint, rgb, spaceOf, unsupported, whiten } from './colors.ts'
import type { File } from './file.ts'
import { bounds, compressedColorKey, type Figure, info, type Page, pageSize } from './pages.ts'
import { placeRgb } from './place.ts'
import { bad, bound, integer, type Stream, stream } from './syntax.ts'

export type Scale = 1 | 2 | 4 | 8
export interface Area {
  x: number
  y: number
  width: number
  height: number
}
async function* compressed(
  file: File,
  data: Uint8Array,
  fig: Figure,
  scale: Scale,
  region?: Area,
  stripHeight?: number,
) {
  const turns = file.budget.turns
  const limits = resolveLimits({ maxPixels: file.maxPixels, maxDecodedBytes: file.workingBytes })
  if (
    fig.encoding === 'JPXDecode' &&
    data[20] === 106 &&
    data[21] === 112 &&
    (data[22] === 120 || data[22] === 50) &&
    fig.source.dict.has('ColorSpace')
  )
    data = (await import('./jpx.ts')).codestream(data)
  const source = new MemorySource(data)
  const decoder =
    data[0] === 255 && data[1] === 79
      ? (await import('../../codecs/jpeg2000-codestream.ts')).codestreamDecoder(data, limits)
      : await (await import('../../codecs/jpeg2000-file.ts')).createJpeg2000Decoder(source, limits)
  if (decoder.width !== fig.width || decoder.height !== fig.height) bad()
  const width = region?.width ?? Math.ceil(fig.width / scale),
    height = region?.height ?? Math.ceil(fig.height / scale)
  const channels =
    decoder.pixelFormat === 'gray8'
      ? 1
      : decoder.pixelFormat === 'rgb8'
        ? 3
        : decoder.pixelFormat === 'rgba8'
          ? 4
          : unsupported(decoder.pixelFormat)
  const count = channels === 4 ? 3 : channels
  const step = stripHeight ?? height
  let result = new Uint8Array(width * Math.min(step, height) * count)
  let rows = 0
  for await (const block of decoder.decode({
    ...region,
    ...(scale > 1 ? { scaleDenominator: scale } : {}),
    ...(turns.signal ? { signal: turns.signal } : {}),
  })) {
    if (turns.due) await turns.next()
    try {
      if (block.width !== width || rows + block.height > height) bad()
      for (let j = 0; j < block.height; j++) {
        const from = j * block.stride
        if (rows && rows % step === 0) {
          yield { result, count, width, height: step }
          result = new Uint8Array(width * Math.min(step, height - rows) * count)
        }
        let to = (rows++ % step) * width * count
        if (channels === 4) {
          for (let p = from; p < from + 4 * width; p += 4) {
            if (block.data[p + 3] !== 255) unsupported('JPEG 2000 with alpha')
            result[to++] = block.data[p] ?? 0
            result[to++] = block.data[p + 1] ?? 0
            result[to++] = block.data[p + 2] ?? 0
          }
        } else result.set(block.data.subarray(from, from + width * count), to)
      }
    } finally {
      block.release?.()
    }
  }
  if (rows !== height) bad()
  yield { result, count, width, height: result.length / (count * width) }
}
type ColorKey = { ranges: number[]; alpha: Uint8Array }
/** The colors of a JPEG or JPEG 2000. The file can keep those of a whole picture. */
export async function* compressedRgb(
  file: File,
  fig: Figure,
  scale: Scale,
  region?: Area,
  stripHeight?: number,
  colorKey?: ColorKey,
) {
  const { source, resources } = fig
  const kept = region || colorKey ? undefined : file.kept?.pictures
  const key = [resources, source.dict.get('ColorSpace'), scale] as const
  const known = kept?.find(source, ...key)
  const row = 3 * Math.ceil(fig.width / scale)
  if (known) {
    // The caller can change a whole picture, but only reads its strips.
    if (!stripHeight) yield known.slice()
    else
      for (let at = 0; at < known.length; at += row * stripHeight)
        yield known.subarray(at, at + row * stripHeight)
    return
  }
  const size = row * Math.ceil(fig.height / scale)
  const copy = kept?.claim(source, size) ? new Uint8Array(size) : undefined
  let at = 0
  for await (const pixels of freshRgb(file, fig, scale, region, stripHeight, colorKey)) {
    if (copy && at + pixels.length <= copy.length) copy.set(pixels, at)
    at += pixels.length
    // The caller can stop after the last strip.
    if (at === copy?.length) kept?.add(source, copy, ...key)
    yield pixels
  }
}
/** Ghostscript counts a line end behind a JPEG 2000 picture as a part of it. */
function withoutLineEnd(data: Uint8Array) {
  const end = data.at(-2) === 13 ? -2 : -1
  const ends = data.at(-1) === 10 && data.at(end - 1) === 217 && data.at(end - 2) === 255
  return ends ? data.subarray(0, end) : data
}
async function* freshRgb(
  file: File,
  fig: Figure,
  scale: Scale,
  region?: Area,
  stripHeight?: number,
  colorKey?: ColorKey,
) {
  const { source: s, resources, encoding, width, height } = fig
  const d = s.dict
  bound(width * height <= file.maxPixels)
  if (d.has('SMaskInData') && d.get('SMaskInData') !== 0)
    unsupported('JPEG 2000 with embedded mask')
  let space = await spaceOf(file, d, resources)
  if (encoding === 'DCTDecode') {
    yield* (await import('./jpeg.ts')).jpegRgb(
      file,
      fig,
      space,
      scale,
      region,
      stripHeight,
      undefined,
      colorKey,
    )
    return
  }
  const data = withoutLineEnd(await file.data(s, true))
  const label = space.label ?? space.kind
  // ISO 32000-1 table 89 ignores Decode for JPX. Poppler, Ghostscript and Firefox all use it, and
  // files rely on it: without it, their photos are negatives.
  const decodeOf = (channels: number) =>
    d.has('Decode') ? file.nums(d.get('Decode'), channels * 2) : undefined
  // Keep the original indices and inks, including the low byte of a 16-bit tint.
  if (space.channels === 4 || space.tint || space.palette) {
    const image = await (await import('./jpx.ts')).componentJpx(
      data,
      width,
      height,
      space.channels,
      label,
      resolveLimits({ maxPixels: file.maxPixels, maxDecodedBytes: file.workingBytes }),
      file.budget.turns,
      space.palette,
    )
    if (colorKey && colorKey.ranges.length !== image.count * 2) bad()
    yield rgb(
      image.result,
      width,
      height,
      image.bits,
      space,
      decodeOf(space.channels),
      colorKey?.ranges,
      colorKey?.alpha,
    )
    return
  }
  const images = compressed(file, data, fig, scale, region, stripHeight)
  const profile = space.profile?.rgb
  for await (const image of images) {
    if (space.kind === 'embedded')
      space = { channels: image.count, kind: image.count === 1 ? 'gray' : 'rgb' }
    if (image.count !== space.channels)
      unsupported(`${label} with ${image.count} compressed components`)
    const decode = decodeOf(space.channels)
    if (colorKey) {
      if (colorKey.ranges.length !== image.count * 2 || stripHeight || scale !== 1) bad()
      yield rgb(
        image.result,
        image.width,
        image.height,
        8,
        space,
        decode,
        colorKey.ranges,
        colorKey.alpha,
      )
    } else if (image.count === 3 && space.kind === 'rgb' && !decode) {
      if (profile) applyRgbIcc(image.result, profile)
      yield image.result
    } else yield rgb(image.result, image.width, image.height, 8, space, decode)
  }
}
async function jbig2(file: File, s: Stream, width: number, height: number) {
  const d = s.dict
  const params = file.params(d, file.filters(d).length - 1)
  const shared = params.get('JBIG2Globals')
  const globals = shared == null ? undefined : await file.data(stream(shared) ?? bad())
  const { jbig2Steps } = await import('../../compression/jbig2.ts')
  const options = { width, height, ...(globals ? { globals } : {}) }
  const { data, work } = await inTurns(
    jbig2Steps(await file.data(s, true), options),
    file.budget.turns,
  )
  // A page can have thousands of small pictures that all take long.
  file.budget.charge(4 * work)
  return data
}

/** The bits of a fax or JBIG2 picture, where 1 is white. The file can keep them. Do not change them. */
async function scanned(file: File, fig: Figure, row: number, isOneBit: boolean) {
  const { source: s, encoding, width, height } = fig
  const kept = file.kept?.pictures
  const known = kept?.find(s, encoding, width, height)
  if (known) return known
  let data: Uint8Array
  let invert = true
  if (encoding === 'JBIG2Decode') {
    if (!isOneBit)
      throw invalidInput('JBIG2 needs a one-bit gray image or mask. Export the scan again.')
    data = await jbig2(file, s, width, height)
  } else {
    // The length before a damage counts packed bytes, not the bytes of the lines.
    const coded = await file.data(s, true, row * height, undefined, {})
    const p = file.params(s.dict, file.filters(s.dict).length - 1)
    if (!isOneBit || integer(p.get('Columns') ?? 1728) !== width) bad()
    const k = integer(p.get('K') ?? 0, -2147483648)
    const steps =
      k < 0
        ? ccittGroup4Steps(coded, width, height, row, 1, p.get('EncodedByteAlign') === true)
        : !k && p.get('EncodedByteAlign') && !p.get('EndOfLine')
          ? ccittModifiedHuffmanSteps(coded, width, height, row, 1)
          : ccittGroup3Steps(coded, width, height, row, 1, k > 0)
    data = await inTurns(steps, file.budget.turns)
    invert = !p.get('BlackIs1')
  }
  if (invert) for (let i = 0; i < data.length; i++) data[i] = 255 - (data[i] ?? 0)
  if (kept?.claim(s, data.length)) kept.add(s, data, encoding, width, height)
  return data
}

/** The samples of a figure that is no JPEG and no JPEG 2000. Rows start at a whole byte. */
async function stored(file: File, fig: Figure) {
  const { source: s, resources, bits, encoding, width, height } = fig,
    d = s.dict
  const space = await spaceOf(file, d, resources)
  const { channels } = space
  const row = Math.ceil((width * bits * channels) / 8)
  const expected = row * height
  bound(expected <= file.workingBytes)
  const decode = d.has('Decode') ? file.nums(d.get('Decode'), channels * 2) : undefined
  const part: { known?: number } = {}
  const data =
    encoding === 'JBIG2Decode' || encoding === 'CCITTFaxDecode'
      ? await scanned(file, fig, row, bits === 1 && channels === 1)
      : await file.data(s, true, expected, undefined, part)
  return { data, row, space, decode, ...part }
}

/** The samples of a figure with one bit for each pixel, eight in a byte. */
export async function packedBits(file: File, fig: Figure) {
  if (fig.bits !== 1 || fig.encoding === 'DCTDecode' || fig.encoding === 'JPXDecode') return
  bound(
    fig.width * fig.height <= file.maxPixels &&
      Math.ceil(fig.width / 8) * fig.height <= file.workingBytes,
  )
  const bits = await stored(file, fig)
  if (bits.space.channels !== 1) return
  if (bits.data.length < bits.row * fig.height) bad()
  if (bits.known !== undefined) {
    // One bit can only stand for a missing sample if one of the two colors is white.
    const colors = rgb(Uint8Array.of(64), 2, 1, 1, bits.space, bits.decode)
    const white = [0, 1].find((bit) =>
      colors.subarray(bit * 3, bit * 3 + 3).every((v) => v === 255),
    )
    if (white === undefined) return
    bits.data.fill(white * 255, bits.known)
  }
  return bits
}

export async function decode(
  file: File,
  fig: Figure,
  layer = false,
  scale: Scale = 1,
  region?: Area,
) {
  const { source: s, bits, encoding, stencil } = fig,
    d = s.dict
  const width = fig.width,
    height = fig.height,
    n = width * height
  bound(n <= file.maxPixels)
  const mask = layer && !stream(file.get(d.get('SMask'))) ? file.get(d.get('Mask')) : null
  if (encoding === 'DCTDecode' || encoding === 'JPXDecode') {
    if (Array.isArray(mask)) throw unsupportedOperation(compressedColorKey)
    for await (const pixels of compressedRgb(file, fig, scale, region))
      return { pixels, alpha: undefined }
    bad()
  }
  bound(n * 3 <= file.workingBytes)
  const { data, row, space, decode, known } = await stored(file, fig)
  const { channels } = space
  const key = Array.isArray(mask) ? file.nums(mask, channels * 2) : undefined
  const expected = row * height
  bound(expected + n * (key ? 4 : 3) <= file.workingBytes)
  const alpha = key ? new Uint8Array(n).fill(255) : undefined
  // Here the missing bits are white already.
  if (
    bits === 1 &&
    channels === 1 &&
    !space.profile &&
    !space.palette &&
    !space.tint &&
    !key &&
    !decode &&
    data.length >= expected
  )
    return { pixels: spreadBits(data, row, width, height, stencil && !layer ? 255 : 0), alpha }
  const pixels = rgb(data, width, height, bits, space, decode, key, alpha)
  if (known !== undefined) whiten(pixels, known, row, bits * channels, 0, width, alpha)
  if (stencil && !layer) for (let i = 0; i < pixels.length; i++) pixels[i] = 255 - (pixels[i] ?? 0)
  return { pixels, alpha }
}

/** Black for 0 and white for 1. Most bytes of a scan are all black or all white. */
function spreadBits(data: Uint8Array, row: number, width: number, height: number, invert: 0 | 255) {
  const pixels = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    const start = y * row,
      line = y * width * 3
    let white = -1
    for (let i = 0; i < row; i++) {
      const byte = Number(data[start + i]) ^ invert
      if (byte === 255) {
        if (white < 0) white = i
        continue
      }
      if (white >= 0) pixels.fill(255, line + white * 24, line + i * 24)
      white = -1
      if (!byte) continue
      const end = Math.min(8, width - 8 * i)
      for (let x = 0, p = line + i * 24; x < end; x++, p += 3)
        if (byte & (128 >> x)) pixels[p] = pixels[p + 1] = pixels[p + 2] = 255
    }
    if (white >= 0) pixels.fill(255, line + white * 24, line + width * 3)
  }
  return pixels
}
export const masked = (fig: Figure) =>
  !fig.stencil && (fig.source.dict.has('SMask') || fig.source.dict.has('Mask'))

/**
 * A figure and one byte of opacity for each pixel. The hidden color is often black, so a pixel that
 * cannot be seen at all becomes white, for programs that ignore the opacity.
 */
export async function withOpacity(file: File, fig: Figure, scale: Scale) {
  const { dict: d } = fig.source
  const { pixels, alpha: key } = await decode(file, fig, true, scale)
  const soft = stream(file.get(d.get('SMask')))
  const mask = soft ?? stream(file.get(d.get('Mask')))
  const width = Math.ceil(fig.width / scale),
    height = Math.ceil(fig.height / scale)
  if (!mask) return { pixels, alpha: key ?? new Uint8Array(width * height).fill(255) }
  const spec = info(file, mask)
  const { width: across, height: down } = spec
  // One byte for each sample needs no copy. Everything else becomes RGB first.
  const plain =
    spec.bits === 8 && !mask.dict.has('Decode') && ['raw', 'FlateDecode'].includes(spec.encoding)
  const step = plain ? 1 : 3
  // A wide picture with a tall mask reads each opacity many times.
  bound(
    across * down <= file.maxPixels &&
      pixels.length + width * height + step * across * down <= file.workingBytes &&
      Math.max(width, across) * Math.max(height, down) <= 120000000,
  )
  const opacity = plain
    ? await file.data(mask, true, across * down)
    : (await decode(file, { ...fig, ...spec, source: mask }, true)).pixels
  if (opacity.length < across * down * step) bad()
  const matte = mask.dict.has('Matte') ? file.get(mask.dict.get('Matte')) : undefined
  const mixed = Array.isArray(matte) ? file.nums(matte, matte.length).map((v) => v * 255) : []
  const alpha = new Uint8Array(width * height)
  const { turns } = file.budget
  if (across === width && down === height && !mixed.length) {
    for (let at = 0, p = 0; at < alpha.length; at++, p += 3) {
      const value = Number(opacity[at * step])
      const seen = soft ? value : 255 - value
      alpha[at] = seen
      if (!seen) pixels[p] = pixels[p + 1] = pixels[p + 2] = 255
    }
    return { pixels, alpha }
  }
  for (let y = 0, at = 0, p = 0; y < height; y++) {
    if (turns.due) await turns.next()
    const top = Math.floor((y * down) / height),
      bottom = Math.max(top + 1, Math.floor(((y + 1) * down) / height))
    for (let x = 0; x < width; x++, at++, p += 3) {
      const left = Math.floor((x * across) / width),
        right = Math.max(left + 1, Math.floor(((x + 1) * across) / width))
      let sum = 0
      for (let j = top; j < bottom; j++)
        for (let i = left; i < right; i++) sum += opacity[(j * across + i) * step] ?? 0
      const mean = sum / ((bottom - top) * (right - left))
      const seen = Math.round(soft ? mean : 255 - mean)
      alpha[at] = seen
      if (seen === 255) continue
      for (let k = 0; k < 3; k++) {
        // With a matte color the stored value is mixed with it already.
        const behind = mixed[mixed.length === 3 ? k : 0]
        const value = pixels[p + k] ?? 0
        const own = behind === undefined ? value : behind + ((value - behind) * 255) / (seen || 1)
        pixels[p + k] = seen ? Math.max(0, Math.min(255, Math.round(own))) : 255
      }
    }
  }
  return { pixels, alpha }
}
export function plain(page: Page, fig: Figure, allowMask = false) {
  const { width, height } = pageSize(page)
  const { dict: d } = fig.source
  const [a, b, c, e, x, y] = fig.matrix
  const box = bounds(fig)
  const close = (a: number, b: number) => Math.abs(a - b) * page.scale < 1e-8
  return (
    (allowMask || (!fig.stencil && !d.has('SMask') && !d.has('Mask'))) &&
    fig.width === width &&
    fig.height === height &&
    !b &&
    !c &&
    close(a, page.width) &&
    close(e, -page.height) &&
    close(x, 0) &&
    close(y, page.height) &&
    close(box[0], 0) &&
    close(box[1], 0) &&
    close(box[2], page.width) &&
    close(box[3], page.height)
  )
}
export async function compose(file: File, page: Page, layers: Figure[]) {
  const { width, height } = pageSize(page)
  bound(width * height * 3 <= file.workingBytes)
  const out = new Uint8Array(width * height * 3).fill(255)
  const sx = width / page.width,
    sy = height / page.height
  const { turns } = file.budget
  let work = 0
  for (const fig of layers) {
    if (turns.due) await turns.next()
    const [left, top, right, bottom] = bounds(fig)
    if (left >= right || top >= bottom) continue
    const {
      width: w,
      height: h,
      source: { dict: d },
    } = fig
    const [a, b, c, e, tx, ty] = fig.matrix
    const det = a * e - b * c
    const x0 = Math.round(left * sx),
      x1 = Math.round(right * sx),
      y0 = Math.round(top * sy),
      y1 = Math.round(bottom * sy)
    const soft = stream(file.get(d.get('SMask')))
    const mask = soft ?? stream(file.get(d.get('Mask')))
    const spec = mask ? info(file, mask) : undefined
    const mw = spec?.width ?? 0,
      mh = spec?.height ?? 0
    work += w * h + mw * mh + (x1 - x0) * (y1 - y0)
    const packed =
      !soft &&
      spec?.encoding === 'JBIG2Decode' &&
      spec.stencil &&
      spec.bits === 1 &&
      !mask?.dict.has('Decode')
    const stride = Math.ceil(mw / 8)
    bound(
      work <= 120000000 &&
        out.length + 4 * w * h + (packed ? stride * mh : 4 * mw * mh) <= file.workingBytes,
    )
    const { pixels, alpha } = await decode(file, fig, true)
    const opacity =
      mask && spec
        ? packed
          ? await jbig2(file, mask, mw, mh)
          : (await decode(file, { ...fig, ...spec, source: mask }, true)).pixels
        : undefined
    if (!opacity && !alpha && !fig.stencil && a > 0 && e < 0 && !b && !c) {
      placeRgb(out, width, pixels, fig, sx, sy, x0, y0, x1, y1)
      continue
    }
    const color = fig.stencil ? paint(fig.color) : 0
    if (opacity && packed && !alpha && !fig.stencil && !b && !c) {
      // An upright scan with a bit for each pixel: the text over the paper of a page.
      const from = new Int32Array(x1 - x0),
        bit = new Int32Array(x1 - x0)
      for (let x = x0; x < x1; x++) {
        const u = (((x + 0.5) / sx - tx) * e) / det
        const inside = u >= 0 && u < 1
        from[x - x0] = inside ? Math.floor(u * w) * 3 : -1
        bit[x - x0] = inside ? Math.floor(u * mw) : 0
      }
      for (let y = y0; y < y1; y++) {
        if (turns.due) await turns.next()
        const v = 1 - (((y + 0.5) / sy - ty) * a) / det
        if (v < 0 || v >= 1) continue
        const row = Math.floor(v * h) * w * 3,
          bits = Math.floor(v * mh) * stride
        let p = (y * width + x0) * 3
        for (let i = 0; i < x1 - x0; i++, p += 3) {
          const at = Number(from[i]),
            m = Number(bit[i])
          if (at < 0 || !(Number(opacity[bits + (m >> 3)]) & (128 >> (m & 7)))) continue
          out[p] = Number(pixels[row + at])
          out[p + 1] = Number(pixels[row + at + 1])
          out[p + 2] = Number(pixels[row + at + 2])
        }
      }
      continue
    }
    for (let y = y0; y < y1; y++) {
      if (turns.due) await turns.next()
      const dy = (y + 0.5) / sy - ty
      let p = (y * width + x0) * 3
      for (let x = x0; x < x1; x++, p += 3) {
        const dx = (x + 0.5) / sx - tx
        const u = (dx * e - dy * c) / det,
          v = 1 - (dy * a - dx * b) / det
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
        const index = Math.floor(v * h) * w + Math.floor(u * w)
        let opacityByte = alpha?.[index] ?? 255
        if (opacity && packed) {
          const mx = Math.floor(u * mw)
          opacityByte =
            (opacity[Math.floor(v * mh) * stride + (mx >> 3)] ?? 0) & (128 >> (mx & 7)) ? 255 : 0
        } else if (opacity) {
          const m = opacity[(Math.floor(v * mh) * mw + Math.floor(u * mw)) * 3] ?? 0
          opacityByte = soft ? m : 255 - m
        }
        const q = index * 3
        if (fig.stencil) opacityByte = 255 - (pixels[q] ?? 0)
        for (let k = 0; k < 3; k++) {
          const value = fig.stencil ? (color >>> (16 - 8 * k)) & 255 : (pixels[q + k] ?? 0)
          out[p + k] = Math.round(
            (opacityByte * value + (255 - opacityByte) * (out[p + k] ?? 0)) / 255,
          )
        }
      }
    }
  }
  return out
}
