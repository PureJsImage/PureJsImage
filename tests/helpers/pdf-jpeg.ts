import { channelSwappingRgbProfile } from '../icc-fixtures.ts'
import { objects, parts, streamObject } from './pdf.ts'
import { calc } from './pdf-tint.ts'

// A constant block per component. Each DC step is one gray level. A
// separate scan per ink allows more than four components in the frame.
export function solidJpeg(values: number[], marker?: number, width = 8, height = 8) {
  const bytes = [255, 216]
  function segment(code: number, payload: number[]) {
    const n = payload.length + 2
    bytes.push(255, code, n >> 8, n & 255, ...payload)
  }
  if (marker !== undefined) segment(238, [65, 100, 111, 98, 101, 0, 100, 0, 0, 0, 0, marker])
  segment(219, [0, ...new Uint8Array(64).fill(8)])
  segment(192, [
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    values.length,
    ...values.flatMap((_, i) => [i + 1, 17, 0]),
  ])
  segment(196, [
    0,
    0,
    0,
    0,
    9,
    ...new Uint8Array(12),
    0,
    1,
    2,
    3,
    4,
    5,
    6,
    7,
    8,
    16,
    1,
    ...new Uint8Array(15),
    0,
  ])
  for (const [i, value] of values.entries()) {
    segment(218, [1, i + 1, 0, 0, 63, 0])
    const delta = value - 128
    const n = 32 - Math.clz32(Math.abs(delta))
    const code = delta < 0 ? (1 << n) - 1 + delta : delta
    const bits = `${n.toString(2).padStart(4, '0') + (n ? code.toString(2).padStart(n, '0') : '')}0`
    const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1')
    for (let j = 0; j < padded.length; j += 8) {
      const b = Number.parseInt(padded.slice(j, j + 8), 2)
      bytes.push(b)
      if (b === 255) bytes.push(0)
    }
  }
  return Buffer.from([...bytes, 255, 217])
}

export const inverse = '/Decode[1 0 1 0 1 0 1 0]'
export function taggedRedJpeg() {
  const bytes = solidJpeg([255, 0, 0], 0)
  const profile = channelSwappingRgbProfile()
  const length = profile.length + 16
  return Buffer.concat([
    bytes.subarray(0, 2),
    Buffer.from([255, 226, length >> 8, length & 255]),
    Buffer.from('ICC_PROFILE\0\x01\x01'),
    profile,
    bytes.subarray(2),
  ])
}
export function jpegPdf(
  bytes: Buffer,
  extra = '',
  space = '/DeviceCMYK',
  more: string[] = [],
  width = 8,
  height = 8,
) {
  const image = streamObject(
    `/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/ColorSpace ${space}/BitsPerComponent 8/Filter/DCTDecode ${extra}`,
    bytes.toString('latin1'),
  )
  const items = parts(`${width} 0 0 ${height} 0 0 cm /X Do`, image, '', more)
  items[1] = items[1]?.replace('/Y 6 0 R', '').replace('2 1]', `${width} ${height}]`) ?? ''
  return objects(items)
}
export function deviceN(n: number) {
  const names = Array.from({ length: n }, (_, i) => `/Ink${i}`)
  return jpegPdf(
    solidJpeg([32, 64, ...new Uint8Array(n - 2).fill(192)]),
    '/DecodeParms<</ColorTransform 0>>',
    `[/DeviceN [${names.join('')}] /DeviceRGB 6 0 R]`,
    [calc(n, 3, n === 2 ? '0' : 'pop '.repeat(n - 3))],
  )
}
