import { invalidInput, limitExceeded } from '../../../errors.ts'
import { inflateBlock } from '../deflate-block.ts'
import { b44 } from './b44.ts'
import type { Channel, Part } from './header.ts'
import { piz } from './piz.ts'

export interface Plane {
  channel: Channel
  width: number
  height: number
  offset: number
}
function rle(data: Uint8Array, out: Uint8Array) {
  let at = 0
  for (let i = 0; i < data.length; ) {
    const tag = ((data[i++] ?? 0) << 24) >> 24
    const count = tag < 0 ? -tag : tag + 1
    if (at + count > out.length || i + (tag < 0 ? count : 1) > data.length)
      throw invalidInput('Invalid OpenEXR run length')
    if (tag < 0) {
      out.set(data.subarray(i, i + count), at)
      i += count
    } else out.fill(data[i++] ?? 0, at, at + count)
    at += count
  }
  if (at !== out.length) throw invalidInput('Incomplete OpenEXR runs')
}
async function predict(data: Uint8Array, size: number, runs: boolean, signal?: AbortSignal) {
  const a = new Uint8Array(size)
  if (runs) rle(data, a)
  else await inflateBlock('OpenEXR', Uint8Array.from(data), a, signal)
  let value = 0
  const out = new Uint8Array(size)
  const half = Math.ceil(size / 2)
  for (let i = 0; i < size; i++) {
    value = (value + (a[i] ?? 0) - (i ? 128 : 0)) & 255
    out[i < half ? 2 * i : (i - half) * 2 + 1] = value
  }
  return out
}

export function layout(part: Part, width: number, height: number, top: number) {
  let size = 0,
    packed = 0
  const planes: Plane[] = []
  for (const channel of part.channels) {
    const { sx, sy, bytes, type } = channel
    const w = width / sx,
      h = Math.ceil((top + height) / sy) - Math.ceil(top / sy)
    planes.push({ channel, width: w, height: h, offset: size })
    size += w * h * bytes
    packed += w * h * (type === 'FLOAT' ? 3 : bytes)
    if (size > 32 * 1024 * 1024)
      throw limitExceeded('OpenEXR block exceeds 32 MiB. Save with smaller tiles.')
  }
  return { planes, size, packed }
}

export async function unpack(
  mode: Part['mode'],
  block: ReturnType<typeof layout>,
  top: number,
  height: number,
  data: Uint8Array,
  signal?: AbortSignal,
) {
  const { size, packed, planes } = block
  const raw = data.length === size
  if (!raw && mode === 'NONE') throw invalidInput('OpenEXR block size differs from its header')
  if (!raw && mode === 'PIZ') return piz(data, planes, size)
  if (!raw && (mode === 'B44' || mode === 'B44A')) return b44(data, planes, size)
  const pxr = !raw && mode === 'PXR24'
  let rows = data
  if (pxr) {
    rows = new Uint8Array(packed)
    await inflateBlock('OpenEXR PXR24', Uint8Array.from(data), rows, signal)
  } else if (!raw) rows = await predict(data, size, mode === 'RLE', signal)
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  let src = 0
  for (let y = top; y < top + height; y++)
    for (const p of planes) {
      const { sy, bytes, type } = p.channel
      if (y % sy) continue
      const w = p.width
      let dest = p.offset + (y / sy - Math.ceil(top / sy)) * w * bytes
      if (!pxr) {
        out.set(rows.subarray(src, src + w * bytes), dest)
        src += w * bytes
        continue
      }
      const n = type === 'FLOAT' ? 3 : bytes
      let value = 0
      for (let i = 0; i < w; i++) {
        let delta = 0
        for (let j = 0; j < n; j++) delta = (delta << 8) | (rows[src + j * w + i] ?? 0)
        value += n === 3 ? delta << 8 : delta
        if (bytes === 2) view.setUint16(dest, value, true)
        else view.setUint32(dest, value, true)
        dest += bytes
      }
      src += n * w
    }
  return out
}
