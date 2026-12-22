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

/** A slide of blocks of 8 x 8 pixels that can be decoded alone, black or white. */
export const ndpiBlocks = (
  columns: number,
  rows: number,
  white: (x: number, y: number) => boolean,
) => {
  const file = readFileSync('tests/fixtures/scientific-containers/indexed.ndpi')
  const jpeg = file.subarray(12, file.indexOf(Uint8Array.of(255, 217), 12) + 2)
  // The scan of the fixture has four blocks, each with a marker behind it.
  const scan = jpeg.indexOf(Uint8Array.of(255, 218))
  const start = scan + 2 + jpeg.readUInt16BE(scan + 2)
  const header = Buffer.from(jpeg.subarray(0, start))
  const frame = header.indexOf(Uint8Array.of(255, 192))
  header.writeUInt16BE(8 * rows, frame + 5)
  header.writeUInt16BE(8 * columns, frame + 7)
  const dark = jpeg.subarray(start, jpeg.indexOf(Uint8Array.of(255, 208), start))
  const light = jpeg.subarray(jpeg.indexOf(Uint8Array.of(255, 210), start) + 2, jpeg.length - 2)
  const total = columns * rows
  const parts: Uint8Array[] = [header]
  const table = Buffer.alloc(4 * total)
  let size = header.length
  for (let i = 0; i < total; i++) {
    const block = white(i % columns, Math.floor(i / columns)) ? light : dark
    table.writeUInt32LE(size, 4 * i)
    parts.push(block, Uint8Array.of(255, i === total - 1 ? 217 : 208 + (i % 8)))
    size += block.length + 2
  }
  const tags = [
    [256, 4, 1, 8 * columns],
    [257, 4, 1, 8 * rows],
    [259, 3, 1, 7],
    [262, 3, 1, 6],
    [273, 4, 1, 12],
    [277, 3, 1, 3],
    [279, 4, 1, size],
    [65420, 3, 1, 1],
    [65421, 4, 1, 40],
    [65426, 4, total, 12 + size],
  ] as const
  const directory = Buffer.alloc(2 + 16 * tags.length + 8)
  directory.writeUInt16LE(tags.length)
  for (const [i, [id, type, count, value]] of tags.entries()) {
    directory.writeUInt16LE(id, 2 + 12 * i)
    directory.writeUInt16LE(type, 4 + 12 * i)
    directory.writeUInt32LE(count, 6 + 12 * i)
    directory.writeUInt32LE(value, 10 + 12 * i)
  }
  const first = Buffer.alloc(12)
  first.set([73, 73, 42, 0])
  first.writeUInt32LE(12 + size + table.length, 4)
  return Buffer.concat([first, ...parts, table, directory])
}
