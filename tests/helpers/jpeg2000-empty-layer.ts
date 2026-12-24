import { readFileSync } from 'node:fs'

// Reuse the generated 17 by 16 block and its MQ bytes. Each copy occupies
// a full block row. Only the packet headers and tile dimensions change.
export function emptyLayer(middle: boolean): Buffer {
  const jp2 = readFileSync('tests/fixtures/jpeg2000/terminal-ff.jp2')
  const stream = jp2.subarray(jp2.indexOf('jp2c') + 4)
  const cod = stream.indexOf(Buffer.of(0xff, 0x52))
  const tile = stream.indexOf(Buffer.of(0xff, 0x90))
  const sod = stream.indexOf(Buffer.of(0xff, 0x93))
  const header = stream.subarray(0, tile + 12)
  const body = stream.subarray(sod + 6, -2)
  header.writeUInt16BE(middle ? 3 : 2, cod + 6)
  if (middle) {
    header.writeUInt32BE(32, 12)
    header.writeUInt32BE(32, 28)
    header[cod + 11] = 2 // 16 rows per block
  }
  // The first packet includes the top block only, or is empty.
  // After the empty packet the first inclusion tag takes two bits (01).
  const packets = middle
    ? [Buffer.of(0xe7, 0xed, 0xbf, 0xc0), body, Buffer.of(0, 0x9f, 0xb6, 0xff, 0), body]
    : [Buffer.of(0, 0xa7, 0xdb, 0x7f, 0x80), body]
  const data = Buffer.concat([Buffer.of(0xff, 0x93), ...packets])
  header.writeUInt32BE(12 + data.length, tile + 6)
  return Buffer.concat([header, data, Buffer.of(0xff, 0xd9)])
}
