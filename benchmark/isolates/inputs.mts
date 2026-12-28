import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { report } from '../../examples/cloudflare-dynamic-worker/sample.ts'

// 24 grayscale planes, each a different ramp. One Deflate strip per plane.
function stack() {
  const count = 24,
    side = 2048,
    directory = 2 + 10 * 12 + 4
  const header = Buffer.alloc(8 + count * directory)
  header.write('II')
  header.writeUInt16LE(42, 2)
  header.writeUInt32LE(8, 4)
  const parts = [header]
  const pixels = Buffer.alloc(side * side)
  let offset = header.length
  for (let frame = 0; frame < count; frame++) {
    for (let i = 0; i < pixels.length; i++) pixels[i] = (i % 128) + frame
    const bytes = deflateSync(pixels)
    let pos = 8 + frame * directory
    header.writeUInt16LE(10, pos)
    pos += 2
    for (const [tag, value] of [
      [256, side],
      [257, side],
      [258, 8],
      [259, 8],
      [262, 1],
      [273, offset],
      [277, 1],
      [278, side],
      [279, bytes.length],
      [284, 1],
    ] as const) {
      header.writeUInt16LE(tag, pos)
      header.writeUInt16LE(tag === 273 || tag === 279 ? 4 : 3, pos + 2)
      header.writeUInt32LE(1, pos + 4)
      header.writeUInt32LE(value, pos + 8)
      pos += 12
    }
    if (frame < count - 1) header.writeUInt32LE(pos + 4, pos)
    parts.push(bytes)
    offset += bytes.length
  }
  return Buffer.concat(parts)
}

let planes: Buffer | undefined
let photo: Buffer | undefined
export const inputs = {
  empty: Buffer.of(0),
  get thumbnail() {
    photo ??= readFileSync(new URL('../agent-tasks/inputs/geyser.jpg', import.meta.url))
    return photo
  },
  page: report(),
  cite: report(),
  get plane() {
    planes ??= stack()
    return planes
  },
}
