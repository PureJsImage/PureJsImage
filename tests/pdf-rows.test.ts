import { deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { inspectionLimits } from '../src/inspect/limits.ts'
import { openPdf, pdfReader } from '../src/readers/pdf.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { objects, parts, streamObject } from './helpers/pdf.ts'

function image(w: number, h: number, data: Uint8Array, dict = '', mask?: string) {
  const picture = streamObject(
    `/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceGray/BitsPerComponent 8 ${dict}`,
    Buffer.from(data).toString('latin1'),
  )
  const items = parts(`${w} 0 0 ${h} 0 0 cm /X Do`, picture, '', mask ? [mask] : [])
  items[1] = (items[1] ?? '').replace('2 1]', `${w} ${h}]`)
  return objects(items)
}
const request = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
async function read(plane: ScientificDataset, x = 0, y = 0, width?: number, height?: number) {
  const chunks: Uint8Array[] = []
  for await (const b of plane.readPlane({
    ...request,
    x,
    y,
    ...(width && { width }),
    ...(height && { height }),
  })) {
    expect(b.y).toBe(y)
    chunks.push(b.data)
    y += b.height
  }
  return Buffer.concat(chunks)
}
async function figure(file: Uint8Array) {
  return (await openPdf(file)).select({ dataset: 0 })
}
const zip = '/Filter/FlateDecode'
const dimensions = [1, 2, 4, 8, 16]
function grid(bits: number, mode: number) {
  const width = 13,
    height = 139,
    mask = (1 << bits) - 1
  const row = Math.ceil((width * bits) / 8)
  const raw = Buffer.alloc(row * height)
  const expected = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    let previous = 0
    for (let x = 0; x < width; x++) {
      const v = (x * 3191 + y * 91) & mask
      expected.fill(Math.round((v * 255) / mask), 3 * (y * width + x), 3 * (y * width + x + 1))
      const value = mode === 2 ? (v - previous) & mask : v
      previous = v
      const at = y * row + Math.floor((x * bits) / 8)
      if (bits === 16) raw.writeUInt16BE(value, at)
      else raw[at] = (raw[at] ?? 0) | (value << (8 - bits - ((x * bits) % 8)))
    }
  }
  const png = Buffer.alloc((row + 1) * height)
  const step = Math.ceil(bits / 8)
  for (let y = 0; y < height; y++) {
    const f = y % 5
    png[y * (row + 1)] = f
    for (let x = 0; x < row; x++) {
      const i = y * row + x
      const a = x < step ? 0 : (raw[i - step] ?? 0),
        b = raw[i - row] ?? 0,
        c = x < step ? 0 : (raw[i - step - row] ?? 0)
      const p = a + b - c
      const best = [a, b, c].sort((l, r) => Math.abs(l - p) - Math.abs(r - p))[0] ?? 0
      const predicted = [0, a, b, (a + b) >> 1, best][f] ?? 0
      png[i + y + 1] = (raw[i] ?? 0) - predicted
    }
  }
  const params = `/BitsPerComponent ${bits}`
  const dict = mode ? `${zip}/DecodeParms<</Columns ${width}/Predictor ${mode}${params}>>` : ''
  return {
    expected,
    file: image(width, height, mode ? deflateSync(mode >= 10 ? png : raw) : raw, params + dict),
  }
}
it('reads packed columns across bands with mixed PNG filters and TIFF differences', async () => {
  for (const bits of dimensions)
    for (const mode of [0, 1, 2, 10, 11, 12, 13, 14, 15]) {
      const { file, expected } = grid(bits, mode)
      const d = await figure(file)
      const crop = await read(d, 3, 126, 7, 6)
      const rows = Array.from({ length: 6 }, (_, i) =>
        expected.subarray((126 + i) * 39 + 9, (126 + i) * 39 + 30),
      )
      expect(crop.equals(Buffer.concat(rows)), `${bits} bits, predictor ${mode}`).toBe(true)
      expect((await read(d)).equals(expected)).toBe(true)
    }
})

it('reads predictor rows that go on for several rows of the picture and end with it', async () => {
  // Ghostscript names no bits for a picture of one bit, so that a filter row has eight picture rows.
  const [width, height] = [16, 803]
  const raw = Uint8Array.from({ length: 2 * height }, (_, i) => (i * 37) & 255)
  const stored: number[] = []
  for (let at = 0; at < raw.length; at += width) {
    const part = raw.subarray(at, at + width)
    stored.push(1, ...part.map((v, i) => v - (part[i - 1] ?? 0)))
  }
  const dict = `${zip}/BitsPerComponent 1/DecodeParms<</Predictor 15/Columns ${width}>>`
  const file = (data: number[]) => image(width, height, deflateSync(Buffer.from(data)), dict)
  const expected = Buffer.alloc(3 * width * height)
  for (let i = 0; i < width * height; i++)
    expected.fill((raw[i >> 3] ?? 0) & (128 >> (i & 7)) ? 255 : 0, 3 * i, 3 * i + 3)
  expect((await read(await figure(file(stored)))).equals(expected)).toBe(true)
  // One byte less than the picture needs is still damage.
  await expect(read(await figure(file(stored.slice(0, -1))))).rejects.toBeInstanceOf(ImageError)
})

it('continues a full row read and restarts on a backward seek', async () => {
  const { file, expected } = grid(8, 15)
  const d = await (await openPdf(file)).select({ page: 1 })
  await read(d, 0, 0, 13, 4)
  expect(await read(d, 0, 128, 13, 1)).toEqual(expected.subarray(128 * 39, 129 * 39))
  expect(d.storage?.counts).toEqual({ starts: 1, tiles: 129 })
  expect(await read(d, 0, 1, 13, 1)).toEqual(expected.subarray(39, 78))
  expect(d.storage?.counts.starts).toBe(2)
})
it('pairs soft masks by row and keeps the first samples of a padded mask', async () => {
  const mask = streamObject(
    `/Subtype/Image/Width 2/Height 160/ColorSpace/DeviceGray/BitsPerComponent 8${zip}`,
    deflateSync(
      Buffer.concat([Buffer.alloc(320, Buffer.of(128, 0)), Buffer.alloc(320, 255)]),
    ).toString('latin1'),
  )
  const file = image(2, 160, deflateSync(Buffer.alloc(320, 12)), `${zip}/SMask 6 0 R`, mask)
  const doc = await openPdf(file)
  expect([...(await read(await doc.select({ dataset: 0 }), 0, 137, 2, 1))]).toEqual([
    12, 12, 12, 128, 255, 255, 255, 0,
  ])
  expect([...(await read(await doc.select({ page: 1 }), 0, 137, 2, 1))]).toEqual([
    133, 133, 133, 255, 255, 255,
  ])
})
it('checks the trailer on a complete read and stops before a damaged tail on a crop', async () => {
  const data = Buffer.alloc(1024 * 256, 47)
  const compressed = deflateSync(data, { level: 0 })
  const cut = compressed.subarray(0, 65536)
  const d = await figure(image(1024, 256, cut, zip))
  expect(await read(d, 2, 1, 1, 1)).toEqual(Buffer.of(47, 47, 47))
  await expect(read(d)).rejects.toBeInstanceOf(ImageError)
  expect(await read(d, 2, 1, 1, 1)).toEqual(Buffer.of(47, 47, 47))
  const padded = await figure(
    image(1024, 256, Buffer.concat([compressed, Buffer.from('\r\n')]), zip),
  )
  expect((await read(padded)).equals(Buffer.alloc(3 * data.length, 47))).toBe(true)
  compressed[compressed.length - 1] = (compressed[compressed.length - 1] ?? 0) ^ 1
  await expect(read(await figure(image(1024, 256, compressed, zip)))).rejects.toBeInstanceOf(
    ImageError,
  )
})
it('bounds expansion and rejects short data', async () => {
  for (const [bytes, dict] of [
    [Buffer.of(3), ''],
    [deflateSync(Buffer.of(3)), zip],
    [deflateSync(Buffer.alloc(1 << 20)), zip],
  ] as const)
    await expect(read(await figure(image(2, 1, bytes, dict)))).rejects.toBeInstanceOf(ImageError)
})
it('handles 512 seeded damaged Flate pictures', async () => {
  let seed = 12994
  const next = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0)
  const input = deflateSync(Buffer.from(Array.from({ length: 99 }, () => next() >>> 24)))
  for (let i = 0; i < 512; i++) {
    const bytes = Buffer.from(input)
    const at = (next() >>> 8) % bytes.length
    bytes[at] = (bytes[at] ?? 0) ^ (1 + ((next() >>> 24) % 255))
    try {
      const result = await read(await figure(image(11, 9, bytes, zip)))
      expect(result.length).toBe(297)
    } catch (e) {
      expect(e).toBeInstanceOf(ImageError)
    }
  }
}, 10000)

it('keeps partial predictor rows when their width differs from the picture', async () => {
  const data = Buffer.alloc(6 * 131)
  for (let i = 0; i < 131; i++) data[6 * i + 1] = i
  const d = await figure(
    image(5, 131, deflateSync(data), `${zip}/DecodeParms<</Columns 5/Predictor 15>>`),
  )
  expect((await read(d, 0, 129, 5, 1))[0]).toBe(129)
  const other = await figure(
    image(1, 655, deflateSync(data), `${zip}/DecodeParms<</Columns 5/Predictor 15>>`),
  )
  const result = await read(other)
  for (let i = 0; i < 131; i++) expect(result[15 * i]).toBe(i)
  expect(await read(other, 0, 6, 1, 1)).toEqual(Buffer.alloc(3))
  expect(await read(other, 0, 7, 1, 1)).toEqual(Buffer.alloc(3))
  expect((await read(other, 0, 8, 1, 3))[6]).toBe(2)
})

it('reads the first RGB row of a 20 MP picture under a small working limit', async () => {
  const prefix = Buffer.alloc(32768, 133)
  const file = image(
    5000,
    4000,
    deflateSync(prefix, { level: 0 }).subarray(0, 24576),
    `${zip}/ColorSpace/DeviceRGB`,
  )
  const doc = await openPdf(file, { maxWorkingBytes: 65536 })
  for (const choice of [{ page: 1 }, { dataset: 0 }]) {
    const d = await doc.select(choice)
    expect(await read(d, 4998, 0, 2, 1)).toEqual(Buffer.alloc(6, 133))
  }
})

it('applies a color key before Decode at an unaligned column', async () => {
  const doc = await openPdf(
    image(3, 1, deflateSync(Buffer.of(0x18)), `${zip}/BitsPerComponent 2/Decode[1 0]/Mask[1 1]`),
  )
  const d = await doc.select({ dataset: 0 })
  expect([...(await read(d, 1, 0, 2, 1))]).toEqual([255, 255, 255, 0, 85, 85, 85, 255])
})

it('stops opening a PDF without figures when the source read is cancelled', async () => {
  const bytes = objects(parts('BT (text) Tj ET'))
  const control = new AbortController()
  let reads = 0
  const source = {
    size: bytes.length,
    async read() {
      reads++
      control.abort(new Error('Stop opening'))
      return bytes
    },
  }
  const open = () =>
    pdfReader.openFile(
      { primary: { id: 'primary', source }, signal: control.signal },
      { limits: inspectionLimits(undefined), candidates: [] },
    )
  await expect(open()).rejects.toThrow('Stop opening')
  await expect(open()).rejects.toThrow('Stop opening')
  expect(reads).toBe(1)
})

it('keeps two live Flate reads separate through cancellation and retry', async () => {
  const layer = (n: number) =>
    streamObject(
      `/Subtype/Image/Width 13/Height 269/ColorSpace/DeviceGray/BitsPerComponent 8${zip}`,
      deflateSync(Uint8Array.from({ length: 13 * 269 }, (_, i) => n + Math.floor(i / 13))).toString(
        'latin1',
      ),
    )
  const doc = await openPdf(objects(parts('/X Do /Y Do', layer(7), '', [layer(42)])))
  const a = await doc.select({ dataset: 0 })
  const b = await doc.select({ dataset: 1 })
  const control = new AbortController()
  const rows = a.readPlane({ ...request, signal: control.signal })[Symbol.asyncIterator]()
  const first = await rows.next()
  if (first.done) throw Error('Missing row')
  expect(first.value.data[0]).toBe(7)
  expect((await read(b, 0, 0, 13, 128))[0]).toBe(42)
  control.abort(new Error('Cancel the first reader'))
  await expect(rows.next()).rejects.toBe(control.signal.reason)
  expect((await read(b, 0, 128, 13, 1))[0]).toBe(170)
  expect(b.storage?.counts.starts).toBe(1)
  expect((await read(a, 0, 128, 13, 1))[0]).toBe(135)
})

it('keeps page color names separate when the same picture is drawn again', async () => {
  const source = streamObject(
    '/Subtype/Image/Width 2/Height 1/ColorSpace/Tone/BitsPerComponent 8/Filter/RunLengthDecode',
    '\x01\0\x01\x80',
  )
  const items = parts('/X Do /X Do', source)
  items[1] = '<</Type/Pages/Count 2/Kids[3 0 R 6 0 R]/MediaBox[0 0 2 1]>>'
  const page = (color: string) =>
    '<</Type/Page/Parent 2 0 R/Contents 4 0 R/Resources<</XObject<</X 5 0 R>>/ColorSpace<</Tone[/Indexed/DeviceRGB 1<000000' +
    color +
    '>]>>>>>>'
  items[2] = page('ff0000')
  items.push(page('00ff00'))
  const doc = await openPdf(objects(items))
  expect([0, 1, 2, 3].map((i) => doc.firstOf(i))).toEqual([0, 0, 2, 2])
  for (const dataset of [0, 1, 3, 2, 0]) {
    const data = await read(await doc.select({ dataset }))
    expect([...data.subarray(3)]).toEqual(dataset < 2 ? [255, 0, 0] : [0, 255, 0])
  }
})

it('discards a paused Flate stream when the last requested band is cancelled', async () => {
  const { file, expected } = grid(8, 15)
  const d = await figure(file)
  const control = new AbortController()
  const rows = d
    .readPlane({ ...request, height: 1, signal: control.signal })
    [Symbol.asyncIterator]()
  expect((await rows.next()).done).toBe(false)
  control.abort(new Error('Cancel the band'))
  await expect(rows.next()).rejects.toBe(control.signal.reason)
  expect(await read(d, 0, 1, 13, 1)).toEqual(expected.subarray(39, 78))
  expect(d.storage?.counts.starts).toBe(2)
})

it('keeps the current row when a request exceeds the output limit', async () => {
  const { file, expected } = grid(8, 15)
  const doc = await openPdf(file, { maxDecodedBytes: 39 })
  const d = await doc.select({ dataset: 0 })
  await read(d, 0, 0, 13, 1)
  await expect(read(d, 0, 1, 13, 2)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  expect(await read(d, 0, 1, 13, 1)).toEqual(expected.subarray(39, 78))
  expect(d.storage?.counts.starts).toBe(1)
})
