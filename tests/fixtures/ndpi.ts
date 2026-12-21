import { readFileSync } from 'node:fs'

// Store the smaller image first so the IFD index differs from the pyramid level.
export const ndpiPyramid = () => {
  const jpeg = (name: string) => {
    const bytes = readFileSync(`tests/fixtures/scientific-containers/${name}.ndpi`)
    return bytes.subarray(12, bytes.indexOf(Uint8Array.of(255, 217), 12) + 2)
  }
  const small = jpeg('slide')
  const large = jpeg('indexed')
  const first = 12 + small.length + large.length
  const count = 12
  const directorySize = 2 + 16 * count + 8 + 16
  const bytes = new Uint8Array(first + 2 * directorySize)
  const view = new DataView(bytes.buffer)
  bytes.set([73, 73, 42, 0])
  view.setUint32(4, first, true)
  bytes.set(small, 12)
  bytes.set(large, 12 + small.length)
  for (const reduced of [true, false]) {
    const dir = reduced ? first : first + directorySize
    const size = reduced ? 8 : 16
    const resolution = dir + directorySize - 16
    view.setUint16(dir, count, true)
    let pos = dir + 2
    const tag = (id: number, type: number, value: number) => {
      view.setUint16(pos, id, true)
      view.setUint16(pos + 2, type, true)
      view.setUint32(pos + 4, 1, true)
      view.setUint32(pos + 8, value, true)
      pos += 12
    }
    tag(256, 4, size)
    tag(257, 4, size)
    tag(259, 3, 7)
    tag(262, 3, 6)
    tag(273, 4, reduced ? 12 : 12 + small.length)
    tag(277, 3, 3)
    tag(279, 4, reduced ? small.length : large.length)
    tag(282, 5, resolution)
    tag(283, 5, resolution + 8)
    tag(296, 3, reduced ? 2 : 3)
    tag(65420, 3, 1)
    tag(65421, 4, reduced ? 20 : 40)
    if (reduced) view.setUint32(pos, first + directorySize, true)
    view.setUint32(resolution, reduced ? 100000 : 43429, true)
    view.setUint32(resolution + 4, reduced ? 2 : 1, true)
    view.setUint32(resolution + 8, reduced ? 40000 : 43422, true)
    view.setUint32(resolution + 12, 1, true)
  }
  return bytes
}
