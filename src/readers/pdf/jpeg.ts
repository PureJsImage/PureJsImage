import {
  type BaselineJpeg,
  decodeBaselineJpeg,
  decodeProgressiveJpeg,
  parseBaselineJpegSource,
  parseCoefficientJpegSource,
  writeYcbcrPixel,
} from '../../codecs/jpeg-baseline.ts'
import { integerIdct } from '../../codecs/jpeg-integer-idct.ts'
import { decodeThumbnail } from '../../codecs/jpeg-thumbnail.ts'
import { unsupportedOperation } from '../../errors.ts'
import { MemorySource } from '../../source.ts'
import { rowColors, type Space, spaceOf, unsupported } from './colors.ts'
import type { File } from './file.ts'
import { isDamage } from './filters.ts'
import { type Figure, info } from './pages.ts'
import type { Area, Scale } from './pixels.ts'
import { samples } from './rows.ts'
import { bad, bound, stream } from './syntax.ts'

// YCCK stores the complements of the first three inks as YCbCr. K passes
// through unchanged. Only the PDF Decode array can invert all four.
function ycck(data: Uint8Array, length: number) {
  const inks = new Uint8ClampedArray(data.buffer, data.byteOffset, length)
  for (let i = 0; i < length; i += 4) {
    writeYcbcrPixel(inks, i, Number(inks[i]), Number(inks[i + 1]), Number(inks[i + 2]))
    inks[i] = 255 - Number(inks[i])
    inks[i + 1] = 255 - Number(inks[i + 1])
    inks[i + 2] = 255 - Number(inks[i + 2])
  }
}

/**
 * Some encoders number the restart markers wrongly or repeat rows after the last one. Only the
 * tolerant way reads them. It starts again, so that every other picture takes the strict way.
 */
async function* baselineBlocks(
  file: File,
  jpeg: BaselineJpeg,
  area: Area,
  scale: Scale,
  native: number | undefined,
) {
  let done = 0
  try {
    for await (const block of decodeBaselineJpeg(jpeg, area, scale, undefined, false, native)) {
      done += block.height
      yield block
    }
    return
  } catch (error) {
    if (!jpeg.restartInterval || !isDamage(error)) throw error
  }
  file.damage?.('Damaged JPEG data repaired. Check the picture.')
  let y = 0
  for await (const block of decodeBaselineJpeg(jpeg, area, scale, undefined, true, native)) {
    y += block.height
    // The rows before the damage are the same in both ways.
    if (y > done) yield block
    else block.release?.()
  }
}

/** Some programs cut the end marker off when they copy a JPEG into a PDF. No pixel is lost then. */
function withEnd(file: File, data: Uint8Array) {
  for (let i = data.length - 2; i >= Math.max(0, data.length - 64); i--)
    if (data[i] === 0xff && data[i + 1] === 0xd9) return data
  file.damage?.('Damaged JPEG data repaired. Check the picture.')
  const whole = new Uint8Array(data.length + 2)
  whole.set(data)
  whole.set([0xff, 0xd9], data.length)
  return whole
}

/** Read a PDF JPEG in RGB bands. Regions use coordinates at the chosen scale. */
export async function* jpegRgb(
  file: File,
  fig: Figure,
  space: Space,
  scale: Scale = 1,
  region?: Area,
  stripHeight?: number,
  room = { bytes: file.workingBytes },
  colorKey?: { ranges: number[]; alpha: Uint8Array },
) {
  const d = fig.source.dict
  const transform =
    file.get(file.params(d, file.filters(d).length - 1).get('ColorTransform')) ?? undefined
  if (transform !== undefined && transform !== 0 && transform !== 1)
    throw unsupportedOperation('Use a PDF program for this JPEG color transform.')
  bound(fig.width * fig.height <= file.maxPixels)
  const source = new MemorySource(withEnd(file, await file.data(fig.source, true)))
  const { channels, kind } = space
  const area = region ?? {
    x: 0,
    y: 0,
    width: Math.ceil(fig.width / scale),
    height: Math.ceil(fig.height / scale),
  }
  const { width, height } = area
  const step = Math.min(height, stripHeight ?? height)
  const check = (w: number, h: number) => {
    if (w !== fig.width || h !== fig.height) bad()
  }
  // DCTDecode supplies samples. Only the PDF color space selects the profile.
  const baseline = await parseBaselineJpegSource(source, false, false, transform, true)
  const progressive = baseline
    ? undefined
    : await parseCoefficientJpegSource(
        source,
        check,
        false,
        room.bytes,
        false,
        () => scale,
        undefined,
        transform,
        true,
      )
  const jpeg = baseline ?? progressive ?? unsupported('JPEG coding process')
  check(jpeg.width, jpeg.height)
  const n = jpeg.components.length
  const gray = kind === 'gray' && n === 3
  if (n !== channels && !gray && !(n === 1 && kind === 'rgb'))
    unsupported(`${space.label ?? kind} with ${n} compressed components`)
  const native = gray || channels === 3 ? undefined : channels
  const rows = jpeg.maximumVerticalSampling * (8 / scale)
  const planes = jpeg.components.reduce(
    (sum, c) =>
      sum +
      2 * jpeg.mcusPerLine * c.horizontalSampling * (c.verticalSampling + 2) * (8 / scale) ** 2,
    0,
  )
  const coefficients =
    progressive?.components.reduce((sum, c) => sum + c.coefficients.byteLength, 0) ?? 0
  // A JPEG soft mask and its picture can both hold coefficients at once.
  room.bytes -= coefficients + planes + width * ((10 + rows) * Math.max(n, 3) + step * 3)
  bound(room.bytes >= 0)
  const blocks = baseline
    ? baselineBlocks(
        file,
        {
          ...baseline,
          chromaBounds: baseline,
          thumbnail: decodeThumbnail,
          ...(kind === 'Lab' && { fullSizeTransform: integerIdct }),
        },
        area,
        scale,
        native,
      )
    : progressive
      ? decodeProgressiveJpeg(
          { ...progressive, chromaBounds: progressive },
          area,
          scale,
          undefined,
          native,
        )
      : bad()
  const decode = d.has('Decode') ? file.nums(d.get('Decode'), 2 * channels) : undefined
  if (colorKey && (colorKey.ranges.length !== 2 * channels || stripHeight || region || scale !== 1))
    bad()
  const convert = rowColors(width, 8, space, decode, colorKey?.ranges)
  let pixels = new Uint8Array(width * step * 3)
  let y = 0
  for await (const block of blocks) {
    try {
      if (file.budget.turns.due) await file.budget.turns.next()
      const { data, stride } = block
      if (block.width !== width || stride !== width * (native ?? 3) || y + block.height > height)
        bad()
      if (jpeg.colorTransform === 'ycck') ycck(data, stride * block.height)
      if (gray) {
        for (let i = 0; i < block.height * stride; i += 3) {
          if (data[i] !== data[i + 1] || data[i] !== data[i + 2])
            unsupported('JPEG with unequal gray components')
          data[i / 3] = Number(data[i])
        }
      }
      for (let j = 0; j < block.height; ) {
        const lines = Math.min(step - (y % step), block.height - j)
        const samples = data.subarray(j * width * channels, (j + lines) * width * channels)
        const offset = (y % step) * width * 3
        convert(
          samples,
          lines,
          0,
          width,
          colorKey?.alpha.subarray(y * width, (y + lines) * width),
          pixels.subarray(offset, offset + lines * width * 3),
        )
        y += lines
        j += lines
        if (y % step === 0 && y < height) {
          yield pixels
          pixels = new Uint8Array(width * Math.min(step, height - y) * 3)
        }
      }
    } finally {
      block.release?.()
    }
  }
  if (y !== height) bad()
  yield pixels
}

// A JPEG mask can end a block between two rows of the smaller picture.
// Keep the rest of that block for the next read.
async function jpegMask(file: File, fig: Figure, area: Area, room: { bytes: number }) {
  const space = await spaceOf(file, fig.source.dict, fig.resources)
  if (space.channels !== 1) unsupported('JPEG mask with several channels')
  const bands = jpegRgb(file, fig, space, 1, area, 16, room)
  let tail: Uint8Array = new Uint8Array()
  let scratch = new Uint8Array()
  return {
    close: () => bands.return(),
    async read(_x: number, _y: number, width: number, height: number) {
      const size = width * height * 3
      if (scratch.length < size) scratch = new Uint8Array(size)
      for (let p = 0; p < size; ) {
        if (!tail.length) {
          const part = await bands.next()
          if (part.done) bad()
          tail = part.value
        }
        const n = Math.min(size - p, tail.length)
        scratch.set(tail.subarray(0, n), p)
        tail = tail.subarray(n)
        p += n
      }
      return scratch
    },
  }
}

// Keep the same cell edges as withOpacity, including on odd-sized figures.
// Read only the mask rows covered by this JPEG band.
export async function* jpegStrips(
  file: File,
  fig: Figure,
  scale: Scale,
  area: Area,
  step: number,
  page: boolean,
) {
  const d = fig.source.dict
  const space = await spaceOf(file, d, fig.resources)
  const room = { bytes: file.workingBytes }
  const strips = jpegRgb(file, fig, space, scale, area, step, room)
  const soft = stream(file.get(d.get('SMask')))
  const mask = soft ?? stream(file.get(d.get('Mask')))
  const rgba = !page && (d.has('SMask') || d.has('Mask'))
  if (!mask && !rgba) {
    yield* strips
    return
  }
  const spec = mask && info(file, mask)
  const { width, x } = area
  const across = Math.ceil(fig.width / scale),
    down = Math.ceil(fig.height / scale)
  const edge = (i: number) => Math.floor((i * fig.width) / across)
  const left = edge(x),
    span = edge(x + width) - left
  const cover = mask && spec ? { ...fig, ...spec, source: mask } : undefined
  const plain = cover?.encoding !== 'DCTDecode' && cover?.bits === 8 && !mask?.dict.has('Decode')
  const start = Math.floor((area.y * fig.height) / down)
  const lines = Math.min(step, area.height)
  if (rgba) room.bytes -= 4 * width * lines
  if (cover) {
    // The mask reader keeps whole input rows and may expand the crop to RGB.
    const rows = Math.min(fig.height - start, lines * scale)
    room.bytes -= rows * (plain ? fig.width : fig.width * 2 + span * 3)
  }
  bound(room.bytes > 0)
  const source = !cover
    ? undefined
    : cover.encoding === 'DCTDecode'
      ? await jpegMask(
          file,
          cover,
          {
            x: left,
            y: start,
            width: span,
            height: Math.floor(((area.y + area.height) * fig.height) / down) - start,
          },
          room,
        )
      : await samples(file, cover, plain, undefined, plain)
  const stride = plain ? fig.width : span,
    offset = plain ? left : 0,
    channels = plain ? 1 : 3
  const columns = new Uint32Array(width + 1)
  for (let i = 0; i <= width; i++) columns[i] = edge(i + x) - left
  let y = area.y
  try {
    for await (const pixels of strips) {
      const h = pixels.length / (3 * width)
      const top = Math.floor((y * fig.height) / down)
      const end = Math.floor(((y + h) * fig.height) / down)
      const alpha = await source?.read(
        left,
        top,
        span,
        end - top,
        undefined,
        file.budget.turns.signal,
      )
      const out = rgba ? new Uint8Array(width * h * 4) : pixels
      for (let j = 0, p = 0, q = 0; j < h; j++, y++) {
        const a = Math.floor((y * fig.height) / down) - top,
          b = Math.floor(((y + 1) * fig.height) / down) - top
        for (let i = 0; i < width; i++, p += 3) {
          let opacity = 255
          if (alpha) {
            if (scale === 1) opacity = Number(alpha[channels * (j * stride + i + offset)])
            else {
              const start = Number(columns[i]),
                stop = Number(columns[i + 1])
              let sum = 0
              for (let r = a; r < b; r++)
                for (let k = start; k < stop; k++)
                  sum += Number(alpha[channels * (r * stride + k + offset)])
              opacity = sum / ((stop - start) * (b - a))
            }
            opacity = Math.round(soft ? opacity : 255 - opacity)
          }
          if (rgba) {
            out[q++] = opacity ? Number(pixels[p]) : 255
            out[q++] = opacity ? Number(pixels[p + 1]) : 255
            out[q++] = opacity ? Number(pixels[p + 2]) : 255
            out[q++] = opacity
          } else if (opacity !== 255) {
            for (let k = p; k < p + 3; k++)
              pixels[k] = Math.round(255 + ((Number(pixels[k]) - 255) * opacity) / 255)
          }
        }
      }
      yield out
    }
  } finally {
    await source?.close()
  }
}
