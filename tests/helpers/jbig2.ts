import { draw, pdf, streamObject } from './pdf.ts'

export const u32 = (x: number) => [x >>> 24, x >>> 16, x >>> 8, x]
export function bits(s: string) {
  return (`${s}0000000`.match(/.{8}/g) ?? []).map((t) => Number.parseInt(t, 2))
}
export function segment(id: number, type: number, body: number[], refs: number[] = [], page = 1) {
  return [...u32(id), type, refs.length * 32 + 1, ...refs, page, ...u32(body.length), ...body]
}
export function region(w = 2, h = 1, x = 0, y = 0, op = 0) {
  return [...u32(w), ...u32(h), ...u32(x), ...u32(y), op]
}
export function page(w = 2, h = 1, flags = 64) {
  return segment(1, 48, [...region(w, h, 0, 0, flags), h === -1 ? 128 : 0, 0])
}
// Horizontal position zero, one two-pixel symbol and one export run.
export function dictionary(id = 2, custom = false, association = 1) {
  return segment(
    id,
    0,
    [
      0,
      custom ? 13 : 1,
      ...u32(1),
      ...u32(1),
      ...bits('011011111100000'),
      128,
      ...bits('0000000001'),
    ],
    custom ? [id - 1] : [],
    association,
  )
}
export function text(id = 3, refinement = false, w = 2) {
  const ids = bits(`00000001${'0'.repeat(133)}`)
  const payload = refinement
    ? [...bits('0000000000001000000100'), 17, 54, 255, 172, ...bits('01')]
    : bits('00000000000001')
  return segment(
    id,
    6,
    [
      ...region(w),
      0,
      refinement ? 19 : 17,
      0,
      0,
      ...(refinement ? [-1, -1, -1, -1] : []),
      ...u32(1),
      ...ids,
      ...payload,
    ],
    [id - 1],
  )
}
export function sharedPdf(mask = false) {
  const shared = streamObject('', Buffer.from(dictionary(2, false, 0)).toString('latin1'))
  const image = streamObject(
    '/Subtype/Image/Width 2/Height 1/Filter/JBIG2Decode/DecodeParms<</JBIG2Globals ' +
      (mask ? 7 : 6) +
      ' 0 R>>' +
      (mask ? '/ImageMask true' : '/BitsPerComponent 1/ColorSpace/DeviceGray'),
    Buffer.from([...page(), ...text()]).toString('latin1'),
  )
  return mask
    ? pdf(
        draw,
        streamObject(
          '/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray/Mask 6 0 R',
          '\0\0',
        ),
        '',
        [image, shared],
      )
    : pdf(draw, image, '', [shared])
}
