// Classic little endian TIFF. The first IFD holds the sensor. A second can hold a JPEG.
type Tag = [number, number, number[]]
interface Input {
  width?: number
  height?: number
  bits?: number
  compression?: number
  pixels?: Uint8Array
  preview?: Uint8Array
  linear?: number
  extra?: Tag[]
}
export function makeDng({
  width = 8,
  height = 6,
  bits = 16,
  compression = 1,
  pixels,
  preview,
  linear,
  extra = [],
}: Input = {}) {
  const raw =
    pixels ??
    new Uint8Array(Uint16Array.from({ length: width * height }, (_, i) => 1024 + i * 17).buffer)
  const result = new Uint8Array(2048 + raw.length + (preview?.length ?? 0))
  const v = new DataView(result.buffer)
  const u16 = (p: number, x: number) => v.setUint16(p, x, true),
    u32 = (p: number, x: number) => v.setUint32(p, x, true)
  result.set([73, 73, 42, 0, 8])
  let cursor = 1024
  function directory(offset: number, tags: Tag[], next = 0) {
    u16(offset, tags.length)
    let p = offset + 2
    for (const [tag, type, numbers] of tags.sort((a, b) => a[0] - b[0])) {
      u16(p, tag)
      u16(p + 2, type)
      u32(p + 4, numbers.length)
      const length = numbers.length * (type === 4 || type === 11 ? 4 : type === 3 ? 2 : 1)
      let q = p + 8
      if (length > 4) {
        u32(q, cursor)
        q = cursor
        cursor += (length + 3) & ~3
      }
      for (const x of numbers) {
        if (type === 11) {
          v.setFloat32(q, x, true)
          q += 4
        } else if (type === 4) {
          u32(q, x)
          q += 4
        } else if (type === 3) {
          u16(q, x)
          q += 2
        } else result[q++] = x
      }
      p += 12
    }
    u32(p, next)
  }
  const pattern: Tag[] = linear
    ? []
    : [
        [33421, 3, [2, 2]],
        [33422, 1, [0, 1, 1, 2]],
      ]
  directory(
    8,
    [
      [256, 4, [width]],
      [257, 4, [height]],
      [258, 3, [bits]],
      [259, 3, [compression]],
      [262, 3, [linear ? 34892 : 32803]],
      [273, 4, [2048]],
      [277, 3, [linear ?? 1]],
      [278, 4, [height]],
      [279, 4, [raw.length]],
      [50706, 1, [1, 4, 0, 0]],
      [
        50721,
        11,
        [
          3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259,
          1.0572252,
        ],
      ],
      [50728, 3, [1, 1, 1]],
      ...pattern,
      ...extra,
    ],
    preview ? 512 : 0,
  )
  result.set(raw, 2048)
  if (preview) {
    directory(512, [
      [254, 4, [1]],
      [256, 4, [width]],
      [257, 4, [height]],
      [258, 3, [8, 8, 8]],
      [259, 3, [7]],
      [262, 3, [6]],
      [273, 4, [2048 + raw.length]],
      [277, 3, [3]],
      [278, 4, [height]],
      [279, 4, [preview.length]],
    ])
    result.set(preview, 2048 + raw.length)
  }
  return result
}

export function opcode(id: number, data: Uint8Array) {
  const a = new Uint8Array(20 + data.length),
    v = new DataView(a.buffer)
  v.setUint32(0, 1)
  v.setUint32(4, id)
  v.setUint32(8, 0x01030000)
  v.setUint32(16, data.length)
  a.set(data, 20)
  return Array.from(a)
}
