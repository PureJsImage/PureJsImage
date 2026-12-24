import { type AbortOptions, throwIfAborted } from '../../../abort.ts'
import { invalidInput, limitExceeded } from '../../../errors.ts'
import { halfFloat } from '../../../float16.ts'
import type { DecodeCounter } from '../../../raster.ts'
import { type ImageSource, readExactly } from '../../../source.ts'
import type { Channel, Level, Part } from './header.ts'
import { layout, unpack } from './unpack.ts'

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
async function chunk(
  source: ImageSource,
  p: Part,
  l: Level,
  col: number,
  row: number,
  options: AbortOptions,
) {
  const id = l.start + row * l.columns + col
  const offset = Number(
    viewOf(await readExactly(source, p.table + id * 8, 8, options)).getBigUint64(0, true),
  )
  const n = (p.multi ? 4 : 0) + (p.tiled ? 20 : 8)
  throwIfAborted(options.signal)
  if (!Number.isSafeInteger(offset) || offset < p.first || offset + n > source.size)
    throw invalidInput('Invalid OpenEXR block offset')
  const header = viewOf(await readExactly(source, offset, n, options))
  throwIfAborted(options.signal)
  const start = p.multi ? 4 : 0
  const top = row * p.th
  if (
    (p.multi && header.getInt32(0, true) !== p.index) ||
    (p.tiled
      ? header.getInt32(start, true) !== col ||
        header.getInt32(start + 4, true) !== row ||
        header.getInt32(start + 8, true) !== l.lx ||
        header.getInt32(start + 12, true) !== l.ly
      : header.getInt32(start, true) !== top + p.dataWindow.y)
  )
    throw invalidInput('OpenEXR block coordinates do not match the offset table')
  const length = header.getUint32(n - 4, true)
  const height = Math.min(p.th, l.height - top)
  const block = layout(p, Math.min(p.tw, l.width - col * p.tw), height, top)
  if (length > block.size || offset + n + length > source.size)
    throw invalidInput('Invalid OpenEXR block length')
  const data = await readExactly(source, offset + n, length, options)
  throwIfAborted(options.signal)
  return {
    planes: block.planes,
    view: viewOf(await unpack(p.mode, block, top, height, data, options.signal)),
  }
}

interface Region extends AbortOptions {
  x: number
  y: number
  width: number
  height: number
}
export async function* stripes(
  source: ImageSource,
  p: Part,
  l: Level,
  channels: Channel[],
  region: Region,
  counter?: DecodeCounter,
) {
  const { x, y, width, height } = region
  const { sx, sy } = channels[0] ?? { sx: 1, sy: 1 }
  const options = region.signal ? { signal: region.signal } : {}
  const stride = width * channels.length * 4
  const indices = channels.map((c) => p.channels.indexOf(c))
  for (let first = y; first < y + height; ) {
    const row = Math.floor((first * sy) / p.th)
    const last = Math.min(y + height, Math.ceil(((row + 1) * p.th) / sy))
    if ((last - first) * stride > 64 * 1024 * 1024)
      throw limitExceeded('OpenEXR output strip exceeds 64 MiB. Read a narrower region.')
    const data = new Uint8Array((last - first) * stride)
    const dest = viewOf(data)
    for (let col = Math.floor((x * sx) / p.tw); col * p.tw < (x + width) * sx; col++) {
      throwIfAborted(region.signal)
      const { view, planes } = await chunk(source, p, l, col, row, options)
      throwIfAborted(region.signal)
      if (counter) counter.tiles++
      for (const [i, index] of indices.entries()) {
        const plane = planes[index]
        if (!plane) throw invalidInput('Unknown OpenEXR channel')
        const origin = (col * p.tw) / sx
        const left = Math.max(x, origin)
        const right = Math.min(x + width, origin + plane.width)
        const bytes = plane.channel.bytes
        for (let line = first; line < last; line++) {
          let src =
            plane.offset +
            ((line - Math.ceil((row * p.th) / sy)) * plane.width + left - origin) * bytes
          let dst = (line - first) * stride + ((left - x) * channels.length + i) * 4
          for (let k = left; k < right; k++, src += bytes, dst += 4 * channels.length) {
            if (bytes === 4) dest.setUint32(dst, view.getUint32(src, true))
            else {
              const half = view.getUint16(src, true)
              if ((half & 0x7c00) === 0x7c00)
                dest.setUint32(dst, ((half & 32768) << 16) | 0x7f800000 | ((half & 1023) << 13))
              else {
                dest.setFloat32(dst, halfFloat(half))
              }
            }
          }
        }
      }
    }
    yield { x, y: first, width, height: last - first, stride, data }
    first = last
  }
}
