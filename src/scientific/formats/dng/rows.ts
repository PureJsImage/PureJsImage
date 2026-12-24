import { type AbortOptions, throwIfAborted } from '../../../abort.ts'
import { jpegLosslessRows } from '../../../codecs/jpeg-lossless.ts'
import { reverseFloatingPredictor } from '../../../codecs/tiff-read.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../../errors.ts'
import { halfFloat } from '../../../float16.ts'
import { defaultImageLimits } from '../../../limits.ts'
import { MemorySource, readExactly } from '../../../source.ts'
import { Turns } from '../../../turns.ts'
import { inflateBlock } from '../deflate-block.ts'
import { type Dng, numbers, one } from './header.ts'

const mib = 1024 * 1024
type Samples = Uint16Array | Float32Array
interface Region extends AbortOptions {
  x: number
  y: number
  width: number
  height: number
}

async function coded(d: Dng, bytes: Uint8Array, w: number, h: number, turns: Turns) {
  const { signal } = turns
  const jxl = d.raw.compression === 52546 || d.raw.compression === 50002
  if (!jxl) {
    if (d.float || d.bits !== 8) throw unsupportedOperation('Lossy DNG JPEG needs 8-bit samples.')
    const { parseBaselineJpeg, decodeBaselineJpeg } = await import(
      '../../../codecs/jpeg-baseline.ts'
    )
    const { integerIdct } = await import('../../../codecs/jpeg-integer-idct.ts')
    const jpeg = parseBaselineJpeg(bytes, false)
    if (!jpeg || jpeg.width !== w || jpeg.height !== h || jpeg.components.length !== d.channels)
      throw unsupportedOperation('Expected a matching baseline JPEG tile in DNG.')
    const data = new Uint8Array(w * h * d.channels)
    for await (const b of decodeBaselineJpeg(
      jpeg,
      { x: 0, y: 0, width: w, height: h },
      1,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      integerIdct,
    )) {
      if (turns.due) await turns.next()
      if (b.format !== (d.channels === 3 ? 'rgb8' : 'gray8'))
        throw unsupportedOperation('Unexpected DNG JPEG color model.')
      data.set(b.data, b.y * w * d.channels)
    }
    return data
  }
  const { createJpegXlCodecDecoder, readJpegXlCodecMetadata } = await import(
    '../../../codecs/jpegxl-codec-decoder.ts'
  )
  const source = new MemorySource(bytes)
  const limits = {
    ...defaultImageLimits,
    maxWidth: w,
    maxHeight: h,
    maxPixels: w * h,
    maxDecodedBytes: 64 * mib,
  }
  const meta = await readJpegXlCodecMetadata(source, limits, signal ? { signal } : {})
  if (!d.float && meta.bitDepth !== d.bits)
    throw invalidInput('JPEG XL sample depth differs from DNG BitsPerSample.')
  const decoder = await createJpegXlCodecDecoder(source, limits, {
    colorOutput: 'preserve',
    ...(signal ? { signal } : {}),
  })
  if (decoder.width !== w || decoder.height !== h) throw invalidInput('Wrong DNG tile dimensions.')
  const mode = (d.channels === 1 ? 'gray' : 'rgb') + (d.float ? 'f32' : d.bits <= 8 ? '8' : '16')
  if (decoder.pixelFormat !== mode)
    throw unsupportedOperation(`Expected ${mode} in DNG tile, got ${decoder.pixelFormat}.`)
  const stride = w * d.channels * (d.float ? 4 : d.bits <= 8 ? 1 : 2)
  const data = new Uint8Array(stride * h)
  let y = 0
  for await (const b of decoder.decode(signal ? { signal } : {})) {
    if (turns.due) await turns.next()
    if (b.width !== w || b.y !== y || y + b.height > h) throw invalidInput('Invalid DNG tile rows')
    for (let j = 0; j < b.height; j++)
      data.set(b.data.subarray(j * b.stride, j * b.stride + stride), y++ * stride)
  }
  if (y !== h) throw invalidInput('Short DNG tile.')
  return data
}

function unpack(
  data: Uint8Array,
  out: Samples,
  i: number,
  start: number,
  n: number,
  bits: number,
  le: boolean,
  float: boolean,
) {
  const v = new DataView(data.buffer, data.byteOffset, data.length)
  if (float) {
    if (bits === 16)
      for (let k = start; k < start + n; k++) out[i++] = halfFloat(v.getUint16(k * 2, le))
    else for (let k = start; k < start + n; k++) out[i++] = v.getFloat32(k * 4, le)
  } else if (bits === 16) {
    for (let k = start; k < start + n; k++) out[i++] = v.getUint16(2 * k, le)
  } else if (bits === 8) {
    out.set(data.subarray(start, start + n), i)
  } else {
    const mask = (1 << bits) - 1
    for (let k = start * bits; k < (start + n) * bits; k += bits) {
      const p = k >>> 3
      const value = ((data[p] ?? 0) << 16) | ((data[p + 1] ?? 0) << 8) | (data[p + 2] ?? 0)
      out[i++] = (value >>> (24 - bits - (k & 7))) & mask
    }
  }
}

// A single lossless JPEG strip can span the whole sensor. Keep its predictor alive across bands.
export async function* bands(d: Dng, r: Region) {
  const { raw, width, height, channels: c, float, bits, source } = d
  const { compression, tiled } = raw
  if (![1, 7, 8, 32946, 34892, 50002, 52546].includes(compression))
    throw unsupportedOperation(
      `DNG compression ${compression} is unsupported. Export uncompressed DNG.`,
    )
  if ((await one(raw, 266, 1)) !== 1 || (await one(raw, 50975, 1)) !== 1 || raw.getTagInfo?.(50974))
    throw unsupportedOperation('Export DNG without reversed bits, subtiles or interleaved rows.')
  const tw = raw.tileWidth ?? width,
    th = raw.tileHeight ?? Math.min(height, await one(raw, 278, height))
  const nx = Math.ceil(width / tw),
    count = nx * Math.ceil(height / th)
  if (
    ![tw, th].every(Number.isSafeInteger) ||
    tw < 1 ||
    th < 1 ||
    tw > 100000 ||
    th > 100000 ||
    count > 131072
  )
    throw limitExceeded('Invalid DNG tile size or too many segments.')
  const offsets = await numbers(raw, tiled ? 324 : 273, [], count)
  const sizes = await numbers(raw, tiled ? 325 : 279, [], count)
  if (offsets.length !== count || sizes.length !== count)
    throw invalidInput('Incomplete DNG segment tables.')
  const predictor = await one(raw, 317, 1)
  const deflate = compression === 8 || compression === 32946
  if (predictor !== 1 && !(deflate && float && [3, 34894, 34895].includes(predictor)))
    throw unsupportedOperation(
      `DNG predictor ${predictor} is unsupported. Export without prediction.`,
    )
  const stride = r.width * c
  const lines = nx === 1 || compression === 1 ? Math.min(64, th) : Math.min(height, th)
  const bytes = lines * stride * (float ? 4 : 2)
  if (bytes > 24 * mib) throw limitExceeded('DNG strip exceeds 24 MiB. Choose a narrower region.')
  const out = float ? new Float32Array(lines * stride) : new Uint16Array(lines * stride)
  const rowBytes = Math.ceil((tw * c * bits) / 8)
  let budget = 512 * mib
  const turns = new Turns(r.signal)
  if (tw * th * count > 4 * 268435456)
    throw limitExceeded('DNG tile padding exceeds the decode limit.')
  for (let y0 = Math.floor(r.y / th) * th; y0 < r.y + r.height; y0 += th) {
    const h = tiled ? th : Math.min(th, height - y0)
    const first = Math.max(r.y, y0),
      last = Math.min(r.y + r.height, y0 + h)
    for (let y = first; y < last; y += lines) {
      const end = Math.min(y + lines, last)
      for (let col = Math.floor(r.x / tw); col * tw < r.x + r.width; col++) {
        throwIfAborted(r.signal)
        if (turns.due) await turns.next()
        const idx = (y0 / th) * nx + col
        const offset = offsets[idx] ?? -1,
          size = sizes[idx] ?? -1
        if (
          !Number.isSafeInteger(offset) ||
          !Number.isSafeInteger(size) ||
          size <= 0 ||
          offset < 8 ||
          offset + size > source.size
        )
          throw invalidInput('DNG segment lies outside the file.')
        const left = Math.max(r.x, col * tw),
          right = Math.min(r.x + r.width, (col + 1) * tw)
        const start = (left - col * tw) * c,
          n = (right - left) * c,
          dst = (left - r.x) * c
        if (compression === 1) {
          const length = rowBytes * (end - y)
          budget -= length
          if (length > 24 * mib || budget < 0)
            throw limitExceeded('DNG uncompressed strip or read budget exceeded.')
          if (size < rowBytes * h) throw invalidInput('Short DNG strip.')
          const data = await readExactly(
            source,
            offset + (y - y0) * rowBytes,
            rowBytes * (end - y),
            r,
          )
          for (let j = 0; j < end - y; j++)
            unpack(
              data.subarray(j * rowBytes),
              out,
              j * stride + dst,
              start,
              n,
              bits,
              d.t.littleEndian,
              float,
            )
          continue
        }
        budget -= size
        if (size > 48 * mib || budget < 0)
          throw limitExceeded('DNG compressed segment or read budget exceeded.')
        const encoded = await readExactly(source, offset, size, r)
        if (compression === 7 && !float) {
          const frame = jpegLosslessRows(
            encoded,
            { limits: { expectedWidth: tw * c, expectedHeight: h } },
            c === 3 ? [3] : [1, 2, 4],
          )
          if (frame.precision > bits)
            throw invalidInput('DNG JPEG precision exceeds BitsPerSample.')
          let j = y0
          for (const row of frame.rows) {
            throwIfAborted(r.signal)
            if (turns.due) await turns.next()
            if (j >= first && j < last) {
              unpack(
                row,
                out,
                ((j - first) % lines) * stride + dst,
                start,
                n,
                frame.precision > 8 ? 16 : 8,
                true,
                false,
              )
              if (nx === 1 && j + 1 < last && (j + 1 - first) % lines === 0) {
                throwIfAborted(r.signal)
                yield { y: j + 1 - lines, height: lines, out }
              }
            }
            j++
          }
        } else {
          if (rowBytes * h > 24 * mib || tw * h * c * 4 > 96 * mib)
            throw limitExceeded('Decoded DNG segment exceeds limits. Export smaller tiles.')
          let data: Uint8Array
          if (deflate) {
            data = new Uint8Array(rowBytes * h)
            await inflateBlock('DNG', Uint8Array.from(encoded), data, r.signal)
            if (predictor !== 1)
              reverseFloatingPredictor(
                data,
                rowBytes,
                h,
                c * (predictor === 3 ? 1 : predictor === 34894 ? 2 : 4),
                bits,
                d.t.littleEndian,
              )
          } else {
            if (compression === 7)
              throw unsupportedOperation(
                'Export DNG with byte-aligned JPEG XL or integer JPEG samples.',
              )
            data = await coded(d, encoded, tw, h, turns)
          }
          const decodedBits = deflate ? bits : float ? 32 : bits <= 8 ? 8 : 16
          const decodedStride = deflate ? rowBytes : tw * c * (decodedBits / 8)
          for (let j = first; j < last; j++) {
            unpack(
              data.subarray((j - y0) * decodedStride),
              out,
              ((j - first) % lines) * stride + dst,
              start,
              n,
              decodedBits,
              deflate && d.t.littleEndian,
              float,
            )
            if (nx === 1 && j + 1 < last && (j + 1 - first) % lines === 0) {
              throwIfAborted(r.signal)
              yield { y: j + 1 - lines, height: lines, out }
            }
          }
        }
      }
      if (compression !== 1 && nx === 1) {
        const remaining = ((last - first - 1) % lines) + 1
        throwIfAborted(r.signal)
        yield { y: last - remaining, height: remaining, out }
        break
      }
      throwIfAborted(r.signal)
      yield { y, height: end - y, out }
    }
  }
}
