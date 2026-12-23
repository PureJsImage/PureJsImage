import { HttpRangeSource } from '../../src/sources/http-range.ts'

const join = Buffer.concat
function ints(...values: number[]) {
  const b = Buffer.alloc(values.length * 4)
  for (const [i, v] of values.entries()) b.writeInt32LE(v, i * 4)
  return b
}
function attr(name: string, type: string, bytes: Buffer) {
  return join([Buffer.from(`${name}\0${type}\0`), ints(bytes.length), bytes])
}
function header(size: number, channels: Buffer, tile?: Buffer) {
  const box = ints(-2, -2, size - 3, size - 3)
  return join([
    ints(20000630, tile ? 514 : 2),
    attr('channels', 'chlist', join([channels, Buffer.alloc(1)])),
    attr('compression', 'compression', Buffer.alloc(1)),
    attr('dataWindow', 'box2i', box),
    attr('displayWindow', 'box2i', ints(0, 0, size - 1, size - 1)),
    attr('lineOrder', 'lineOrder', Buffer.from([tile ? 0 : 1])),
    attr('pixelAspectRatio', 'float', ints(0x3f800000)),
    attr('screenWindowCenter', 'v2f', ints(0, 0)),
    attr('screenWindowWidth', 'float', ints(0x3f800000)),
    ...(tile ? [attr('tiles', 'tiledesc', tile)] : []),
    Buffer.alloc(1),
  ])
}
function channel(name: string, type: number, sampling = 1) {
  return join([Buffer.from(`${name}\0`), ints(type, 0, sampling, sampling)])
}
function assemble(head: Buffer, chunks: Buffer[], reverse = false) {
  const table = Buffer.alloc(chunks.length * 8)
  let offset = head.length + table.length
  const order = [...chunks.entries()]
  if (reverse) order.reverse()
  for (const [index, chunk] of order) {
    table.writeBigUInt64LE(BigInt(offset), index * 8)
    offset += chunk.length
  }
  return join([head, table, ...order.map(([, chunk]) => chunk)])
}
export function mixed() {
  const head = header(4, join([channel('ID', 0), channel('Z', 2), channel('diffuse.R', 1, 2)]))
  return assemble(
    head,
    Array.from({ length: 4 }, (_, y) => {
      const data = join([
        ints(-1, -2, -3, -4),
        ints(0x7f800000, -0x80000000, 0x7fc12345, 0x3f800000),
        y % 2 ? Buffer.alloc(0) : ints(y === 0 ? 0x40003c00 : 0x44004200),
      ])
      return join([ints(y - 2, data.length), data])
    }),
    true,
  )
}
export function pyramid(rip: boolean) {
  const head = header(4, channel('Y', 0), join([ints(4, 4), Buffer.from([rip ? 2 : 1])]))
  const blocks: Buffer[] = []
  for (let ly = 0; ly < 3; ly++)
    for (let lx = 0; lx < 3; lx++) {
      if (!rip && lx !== ly) continue
      const pixels = ints(...Array<number>((4 >> lx) * (4 >> ly)).fill(10 * ly + lx))
      blocks.push(join([ints(0, 0, lx, ly, pixels.length), pixels]))
    }
  return assemble(head, blocks)
}

// Supply only the bytes requested from a 100 megapixel, 400 MB UINT file.
export function largeTiles() {
  const tile = 200,
    columns = 50,
    count = columns * columns
  const head = header(columns * tile, channel('ID', 0), join([ints(tile, tile), Buffer.alloc(1)]))
  const table = Buffer.alloc(count * 8)
  const stride = 20 + 4 * tile * tile
  const first = head.length + table.length
  for (let i = 0; i < count; i++) table.writeBigUInt64LE(BigInt(first + i * stride), 8 * i)
  const prefix = join([head, table])
  const size = first + count * stride
  return HttpRangeSource.open('https://example.invalid/test.exr', {
    fetch: async (_, init) => {
      const range = new Headers(init?.headers).get('range')?.match(/^bytes=(\d+)-(\d+)$/u)
      if (!range) throw new Error('Expected a range')
      const start = Number(range[1]),
        end = Math.min(size - 1, Number(range[2]))
      const bytes = Buffer.alloc(end - start + 1)
      if (start < first) prefix.copy(bytes, 0, start)
      for (
        let i = Math.max(0, Math.floor((start - first) / stride));
        first + i * stride <= end;
        i++
      ) {
        const pos = first + i * stride
        const block = Buffer.alloc(stride, i % 251)
        ints(i % columns, Math.floor(i / columns), 0, 0, stride - 20).copy(block)
        block.copy(bytes, Math.max(0, pos - start), Math.max(0, start - pos))
      }
      return new Response(bytes, {
        status: 206,
        headers: { 'Content-Range': `bytes ${start}-${end}/${size}`, ETag: '"file"' },
      })
    },
  })
}

export function rgbChannels(type: number, sampling = 1, alpha = type) {
  const head = header(
    2,
    join([channel('A', alpha), ...['B', 'G', 'R'].map((name) => channel(name, type, sampling))]),
  )
  return assemble(
    head,
    [0, 1].map((y) => {
      const values = ints(1, 1, ...(sampling === 1 ? [2, 2, 3, 3, 4, 4] : y ? [] : [2, 3, 4]))
      return join([ints(y - 2, values.length), values])
    }),
    true,
  )
}
