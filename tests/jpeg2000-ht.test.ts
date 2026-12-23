import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createJpeg2000CodestreamDecoder, jpeg2000Codec } from '../src/codec-entries/jpeg2000.ts'
import { codestreamDecoder } from '../src/codecs/jpeg2000-codestream.ts'
import { ImageError } from '../src/errors.ts'
import { extract } from '../src/inspect/node.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'
import { jp2Reader } from '../src/scientific/readers/jp2.ts'
import { MemorySource } from '../src/source.ts'
import { reusedSource } from './hostile-source.ts'

const fixture = (name: string) => readFileSync(`tests/fixtures/htj2k/${name}`)
const images = createNodeImageLibrary([jpeg2000Codec])
const pixels = async (data: Uint8Array) => (await (await images.open(data)).toRaw()).data
const hex = (s: string) => Buffer.from(s, 'hex')

it('reconstructs lossless HT tiles and crops across both tile boundaries', async () => {
  const input = fixture('tiles.jhc')
  const picture = await images.open(input)
  expect(await picture.metadata()).toMatchObject({ width: 37, height: 35, mimeType: 'image/jphc' })
  const source = Uint8Array.from(
    { length: 37 * 35 * 3 },
    (_, i) => 17 * i + 53 * Math.floor(i / 111) + Math.floor((i * i) / 173),
  )
  expect([...(await picture.toRaw()).data]).toEqual([...source])
  const crop = await picture.crop({ x: 23, y: 23, width: 2, height: 2 }).toRaw()
  const p = (23 * 37 + 23) * 3
  expect([...crop.data]).toEqual([...source.slice(p, p + 6), ...source.slice(p + 111, p + 117)])
})

it('reads JPH, a CPF profile and a reduced resolution', async () => {
  const input = fixture('tiny.jhc')
  const header = hex(
    '0000000c6a5020200d0a870a00000014667479706a706820000000006a7068200000002d6a703268000000166968647200000002000000020001070700000000000f636f6c7201000000000011000000006a703263',
  )
  const jph = Buffer.concat([header, input])
  expect(await (await images.open(jph)).metadata()).toMatchObject({ mimeType: 'image/jph' })
  expect([...(await pixels(jph))]).toEqual([1, 2, 3, 4])
  const cod = input.indexOf(hex('ff52'))
  const raw = Buffer.concat([input.subarray(0, cod), hex('ff5900040000'), input.subarray(cod)])
  expect([...(await pixels(raw))]).toEqual([1, 2, 3, 4])
  const output: number[] = []
  for await (const block of createJpeg2000CodestreamDecoder(raw).decode({ scaleDenominator: 2 }))
    output.push(...block.data)
  expect(output).toEqual([3])
})

it('matches OpenJPEG 2.5.4 within one on irreversible RGB samples', async () => {
  const expected = fixture('lossy.raw')
  const data = await pixels(fixture('lossy.jhc'))
  expect(data.length).toBe(expected.length)
  let error = 0
  for (let i = 0; i < data.length; i++)
    error = Math.max(error, Math.abs((data[i] ?? 0) - (expected[i] ?? 0)))
  expect(error).toBeLessThanOrEqual(1)
})

const signed = async (input: Buffer) => {
  const doc = await jp2Reader.open({ primary: { id: 'primary', source: new MemorySource(input) } })
  const dataset = await doc.openDataset('image')
  const result: number[] = []
  for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < view.byteLength; i += 2) result.push(view.getInt16(i))
  }
  return result
}

it('keeps the original 12-bit signed samples', async () => {
  expect(await signed(fixture('signed.jhc'))).toEqual(
    Array.from({ length: 31 * 32 }, (_, i) => ((i * 121) % 4096) - 2048),
  )
})

// OpenJPH, signed 2 by 2 with no decomposition. The cleanup for
// [2, 0, 0, -3] is ea0ad300. Start it one bit plane higher to exercise
// refinement. The two and three pass outputs were checked with OpenJPEG.
const packet = (payload: string, layers = 1) => {
  const header = hex(
    'ff4fff5100294000000000020000000200000000000000000000000200000002000000000000000000018f0101ff500008000200000007ff52000c00020001000004044001ff5c00042078ff90000a0000000000000001ff93',
  )
  header.writeUInt16BE(layers, header.indexOf(hex('ff52')) + 6)
  header.writeUInt32BE(14 + payload.length / 2, header.length - 8)
  return Buffer.concat([header, hex(payload), hex('ffd9')])
}

it('decodes significance signs, reverse refinement bits and empty segments', async () => {
  expect(await signed(packet('c0019080ea0ad30007'))).toEqual([5, 1, -1, -7])
  expect(await signed(packet('c001c420ea0ad3000102'))).toEqual([4, 0, 1, -7])
  expect(await signed(packet('c001c400ea0ad300'))).toEqual([5, 0, 0, -7])
  // The same refinement bytes split after the first pass.
  expect(await signed(packet('c0019080ea0ad30001c202', 2))).toEqual([4, 0, 1, -7])
})

it('uses the cleanup after placeholder passes', async () => {
  expect(await signed(packet('c001d100ea0ad300'))).toEqual([2, 0, 0, -3])
})

it('refuses an empty cleanup and a second cleanup with advice for the caller', async () => {
  await expect(signed(packet('c00100'))).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    message: expect.stringContaining('this one has 0. Export the original picture again'),
  })
  // The first set ends with two empty refinement passes. The next
  // layer adds a cleanup at plane zero.
  await expect(signed(packet('c001c400ea0ad300c8ea0ad300', 2))).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
    message: expect.stringContaining('Export it with one quality layer'),
  })
})

describe('small files that ask for much work', () => {
  const u16 = (...n: number[]) => n.flatMap((x) => [x >> 8, x & 255])
  const u32 = (...n: number[]) => n.flatMap((x) => u16(x >>> 16, x & 65535))
  const segment = (marker: number, ...data: number[]) => [
    ...[255, marker],
    ...u16(data.length + 2),
    ...data,
  ]
  /** Code blocks of 4 by 4 samples. Open it, which reads all packet headers. */
  const open = (
    [width, height, tileWidth, tileHeight]: [number, number, number, number],
    { components = 1, layers = 1, precinct = [] as number[] },
    ...tiles: Uint8Array[]
  ) => {
    const samples = Array.from({ length: components }, () => [7, 1, 1]).flat()
    const file = Buffer.concat([
      hex('ff4f'),
      Buffer.from([
        ...segment(
          0x51,
          ...[64, 0, ...u32(width, height, 0, 0, tileWidth, tileHeight, 0, 0)],
          ...[...u16(components), ...samples],
        ),
        ...segment(0x50, 0, 2, 0, 0, 0, 0),
        ...segment(0x52, precinct.length, 0, ...u16(layers), 0, 0, 0, 0, 64, 1, ...precinct),
        ...segment(0x5c, 64, 64),
      ]),
      ...tiles.flatMap((body, i) => [
        Buffer.from([255, 0x90, 0, 10, ...u16(i), ...u32(14 + body.length), 0, 1, 255, 0x93]),
        body,
      ]),
      hex('ffd9'),
    ])
    const { width: columns, height: rows } = createJpeg2000CodestreamDecoder(file)
    return { bytes: file.length, columns, rows }
  }
  const small = { precinct: [0x22] }

  it('needs a byte for each packet before it makes any', () => {
    expect(() => open([8192, 8192, 8192, 8192], small, Buffer.alloc(1))).toThrow(
      'tile 0 needs 4194304 packets, and the data has 93 bytes',
    )
  })
  it('does not search all blocks for each precinct', () => {
    const result = open([1024, 1024, 1024, 1024], small, Buffer.alloc(65_536))
    expect(result).toMatchObject({ columns: 1024, rows: 1024 })
  })
  it('does not visit each block that one bit leaves out', () => {
    // The first packet has the first of 262,144 blocks. The later ones leave out all others.
    const first = [0xff, 0x7f, 0xfc, 0x40, 0, 0, 0, 0, 0]
    const rest = Array.from({ length: 16_383 }, () => [0x80, 0, 0, 0]).flat()
    open([2048, 2048, 2048, 2048], { layers: 16_384 }, Uint8Array.from([...first, ...rest]))
  })
  it('opens 45,000 tiles of three components', () => {
    const tiles = new Array<Uint8Array>(45_000).fill(Buffer.alloc(3))
    expect(open([45_000, 1, 1, 1], { components: 3 }, ...tiles).columns).toBe(45_000)
  })
})

it('selects MQ or HT coding for each tile', async () => {
  const ht = fixture('tiny.jhc')
  ht.writeUInt32BE(4, 8)
  const classic = readFileSync('tests/fixtures/dicom/lossless-gray8.j2k')
  const sot = classic.indexOf(hex('ff90'))
  const tile = classic.subarray(sot, sot + 12)
  const styles = classic.subarray(classic.indexOf(hex('ff52')), classic.indexOf(hex('ff64')))
  tile.writeUInt16BE(1, 4)
  tile.writeUInt32BE(tile.readUInt32BE(6) + styles.length, 6)
  const mixed = Buffer.concat([ht.subarray(0, -2), tile, styles, classic.subarray(sot + 12)])
  expect([...(await pixels(mixed))]).toEqual([1, 2, 0, 127, 3, 4, 128, 255])
})

it('rejects a missing CAP and a cleanup shorter than its suffix', async () => {
  const b = fixture('tiny.jhc')
  b[b.indexOf(hex('ff50')) + 1] = 0x64
  await expect(pixels(b)).rejects.toThrow(/CAP/)
  await expect(signed(packet('c00120ea0ad3ff'))).rejects.toThrow(/cleanup/)
})

it('finishes 512 seeded damaged streams with pixels or an ImageError', async () => {
  const inputs = [
    fixture('tiny.jhc'),
    fixture('signed.jhc'),
    packet('c001c420ea0ad3000102'),
    fixture('lossy.jhc'),
  ]
  let seed = 991
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 512; i++) {
    const input = Buffer.from(inputs[i % inputs.length] ?? [])
    const pos = random() % input.length
    input[pos] = (input[pos] ?? 0) ^ (1 << (random() >>> 29))
    try {
      const decoder = createJpeg2000CodestreamDecoder(
        i % 7 === 0 ? input.subarray(0, pos) : input,
        { maxWidth: 128, maxHeight: 128 },
      )
      for await (const block of decoder.decode()) block.release?.()
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
    }
  }
}, 3000)

it('uses subsampled chroma when the JPH color is unknown', async () => {
  const data = fixture('yuv.jph')
  expect((await (await images.open(data)).metadata()).colorSpace).toBe('sYCC')
  expect([...(await pixels(data))]).toEqual([
    11, 10, 10, 41, 40, 40, 197, 202, 202, 251, 255, 255, 24, 23, 23, 51, 50, 50, 156, 161, 161, 36,
    41, 41,
  ])
  const raw = data.subarray(data.indexOf(hex('ff4fff51')))
  expect(await pixels(raw)).toEqual(await pixels(data))
})

it('decodes the one-bit low band without decomposition', async () => {
  // OpenJPH 0.33.0 with bitspersample=1 and resolutions=1.
  const stream = hex(
    'ff4fff510029400000000003000000020000000000000000000000030000000200000000000000000001000101ff500008000200000000ff52000c00020001000004044001ff5c00042000ff90000a0000000000130001ff93e40097b400ffd9',
  )
  expect([...(await pixels(stream))]).toEqual([255, 0, 255, 0, 0, 255])
})

it('identifies raw HT photos and signed arrays without a filename', async () => {
  const { inspect } = await import('../src/inspect/index.ts')
  expect(await inspect(fixture('tiles.jhc'))).toMatchObject({
    reader: { id: 'purejsimage/codecs/jp2' },
  })
  expect(await inspect(fixture('signed.jhc'))).toMatchObject({ reader: { id: 'purejsimage/jp2' } })
})

it('rejects Part 2 transforms and mixed blocks within one component', async () => {
  const part2 = fixture('tiny.jhc')
  part2.writeUInt16BE(0xc0a0, 6)
  await expect(pixels(part2)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  const mixed = fixture('tiny.jhc')
  mixed[mixed.indexOf(hex('ff52')) + 12] = 0xc0
  await expect(pixels(mixed)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('uses the entire signed range for display while keeping native measurements', async () => {
  const stream = fixture('signed.jhc')
  expect([...(await pixels(stream))]).toEqual(
    Array.from({ length: 31 * 32 }, (_, i) => Math.round((((i * 121) % 4096) * 255) / 4095)),
  )
})

it('checks 512 seeded mutations of a JPH container and its packets', async () => {
  const source = fixture('yuv.jph')
  let seed = 25
  for (let i = 0; i < 512; i++) {
    const data = Buffer.from(source)
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const pos = seed % data.length
    data[pos] = (data[pos] ?? 0) ^ (1 << (seed >>> 29))
    try {
      await pixels(data)
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
    }
  }
}, 3000)

it('keeps the fourth component in the raw HTJ2K decoder', async () => {
  // OpenJPH 0.33.0, 3 by 2 RGBA, bytes 0 through 23, one resolution.
  const stream = hex(
    'ff4fff510032400000000003000000020000000000000000000000030000000200000000000000000004070101070101070101070101ff500008000200000000ff52000c00020001010004044001ff5c00042040ff64001700014f70656e4a50482056657220302e33332e302eff90000a0000000000390001ff93c05600fdf2fa6ebbfa000000f9b600c04ac002fdb400c04802fdb400c05600f9f0f86c3afa000000f9b600ffd9',
  )
  const result: number[] = []
  for await (const block of createJpeg2000CodestreamDecoder(stream).decode())
    result.push(...block.data)
  expect(result).toEqual(Array.from({ length: 24 }, (_, i) => i))
  expect([...(await pixels(stream))]).toEqual(result)
})

it('says that a TIFF cannot hold HTJ2K tiles', async () => {
  const rows = codestreamDecoder(fixture('tiny.jhc'), {}).decode()
  await expect(rows[Symbol.asyncIterator]().next()).rejects.toThrow('HTJ2K tiles are read from JP2')
})

it('reduces a wavelet grid that starts at (1, 1)', async () => {
  const input = fixture('offset.jhc')
  const decoder = createJpeg2000CodestreamDecoder(input)
  const pixels: number[] = []
  for await (const block of decoder.decode({ scaleDenominator: 2 })) pixels.push(...block.data)
  // OpenJPEG and OpenJPH with skipres=1.
  expect(pixels).toEqual([25, 32, 52, 59])
  for await (const block of decoder.decode({ scaleDenominator: 2, x: 1, y: 1 }))
    expect([...block.data]).toEqual([59])
})

it('rounds both ends of an odd HTJ2K image on the reduced grid', async () => {
  // The offset fixture recipe with np.full((3, 3), 128, 'u1'). OpenJPH
  // returns one sample. Only (2, 2) lies on the grid inside [1, 4).
  const input = hex(
    'ff4fff510029400000000004000000040000000100000001000000030000000300000001000000010001070101ff500008000200000001ff52000c00020001000104044001ff5c00072048484848ff64001700014f70656e4a50482056657220302e33332e302eff90000a0000000000100001ff930000ffd9',
  )
  const decoder = createJpeg2000CodestreamDecoder(input)
  const pixels: number[] = []
  for await (const block of decoder.decode({ scaleDenominator: 2 })) pixels.push(...block.data)
  expect(pixels).toEqual([128])
  expect(() => decoder.decode({ scaleDenominator: 2, x: 1, width: 1 })).toThrow(/region/)
})

it('reads HT profile 3 with a zero CPF and still checks the coding flags', async () => {
  const b = fixture('tiny.jhc')
  b.writeUInt16BE(0x4003, 6)
  const at = b.indexOf(hex('ff52'))
  const stream = Buffer.concat([b.subarray(0, at), hex('ff5900040000'), b.subarray(at)])
  expect([...(await pixels(stream))]).toEqual([1, 2, 3, 4])
  stream.writeUInt16BE(0xc003, 6)
  await expect(pixels(stream)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('stops reading packet headers when the signal is aborted', async () => {
  // 32 x 32 pixels with 16,384 layers for each of 64 precincts, and one byte for each packet.
  const header = hex(
    'ff4fff510029400000000020000000200000000000000000000000200000002000000000000000000001070101ff500008000200000000ff52000d0100400000000000400122ff5c00044040ff90000a00000010000e0001ff93',
  )
  const file = Buffer.concat([header, Buffer.alloc(2 ** 20, 0x80), hex('ffd9')])
  const control = new AbortController()
  const reason = new Error('Closed by the person')
  const source = {
    size: file.length,
    async read(offset: number, length: number) {
      // The last read takes the whole stream. Nothing waits after it.
      if (length > 2 ** 19) setTimeout(() => control.abort(reason))
      return file.subarray(offset, offset + length)
    },
  }
  const region = { x: 0, y: 0, width: 8, height: 8 }
  await expect(extract(source, { region, signal: control.signal })).rejects.toBe(reason)
})

it.each([0, 1])('honors cancellation after %i HTJ2K blocks', async (count) => {
  const decoder = createJpeg2000CodestreamDecoder(fixture('tiles.jhc'))
  const control = new AbortController()
  const blocks = decoder.decode({ signal: control.signal })[Symbol.asyncIterator]()
  if (count) expect((await blocks.next()).done).toBe(false)
  const reason = new Error('Stop decoding')
  control.abort(reason)
  await expect(blocks.next()).rejects.toBe(reason)
  expect((await blocks.next()).done).toBe(true)
})

it.each(['empty.j2k', 'layers.j2k'])('reads classic JPEG 2000 packets in %s', async (file) => {
  const decoder = createJpeg2000CodestreamDecoder(fixture(file))
  const rows: Uint8Array[] = []
  for await (const block of decoder.decode()) rows.push(block.data)
  const expected =
    file === 'empty.j2k'
      ? Buffer.alloc(128 * 128, 128)
      : Buffer.from(
          Uint8Array.from({ length: 48 * 48 }, (_, i) => 17 * i + Math.floor((i * i) / 7)),
        )
  expect(Buffer.concat(rows)).toEqual(expected)
})

it('lets the caller cancel while a single HT tile gives out rows', async () => {
  const bytes = packet('00')
  // One tall tile. Every coefficient is zero.
  bytes.writeUInt32BE(512, 12)
  bytes.writeUInt32BE(512, 28)
  const doc = await jp2Reader.open({ primary: { id: 'image', source: new MemorySource(bytes) } })
  const dataset = await doc.openDataset('image')
  const control = new AbortController()
  const reason = new Error('Stop after the first rows')
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => control.abort(reason)
  try {
    const read = async () => {
      for await (const block of dataset.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        signal: control.signal,
      })) {
        if (!block.y) port2.postMessage(null)
        now += 200
      }
    }
    await expect(read()).rejects.toBe(reason)
  } finally {
    port1.close()
    port2.close()
    clock.mockRestore()
    await doc.close?.()
  }
})

it('keeps HTJ2K packet bytes when the source reuses its buffer', async () => {
  const source = reusedSource(fixture('tiny.jhc'))
  const decoder = await jpeg2000Codec.createDecoder?.(source, defaultImageLimits)
  if (!decoder) throw new Error('Missing JPEG 2000 decoder')
  await source.read(0, 12)
  const result: number[] = []
  for await (const block of decoder.decode()) result.push(...block.data)
  expect(result).toEqual([1, 2, 3, 4])
})

it('keeps unread HTJ2K tiles when another read uses the same buffer', async () => {
  const bytes = fixture('tiles.jhc')
  const source = reusedSource(bytes)
  const doc = await jp2Reader.open({ primary: { id: 'image', source } })
  const dataset = await doc.openDataset('image')
  const result: Uint8Array[] = []
  try {
    for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
      result.push(block.data)
      await source.read(0, 12)
    }
    expect(Buffer.concat(result)).toEqual(Buffer.from(await pixels(bytes)))
  } finally {
    await doc.close?.()
  }
})

it('names a region of interest, which no other program could confirm in HT files', async () => {
  const [ht, classic] = [
    fixture('tiny.jhc'),
    readFileSync('tests/fixtures/dicom/lossless-gray8.j2k'),
  ]
  // RGN for component 0 with a shift of 5 bits, in front of the first tile.
  const marked = (bytes: Buffer) => {
    const at = bytes.indexOf(Buffer.from([0xff, 0x90]))
    const region = Buffer.from([0xff, 0x5e, 0, 5, 0, 0, 5])
    return Buffer.concat([bytes.subarray(0, at), region, bytes.subarray(at)])
  }
  await expect(pixels(marked(ht))).rejects.toThrow('stores a region of interest')
  expect(() => createJpeg2000CodestreamDecoder(marked(classic))).not.toThrow()
})
