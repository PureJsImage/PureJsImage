import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { psdCodec } from '../src/codec-entries/psd.ts'
import { convert, ImageError, inspect } from '../src/index.ts'
import { decodeFixture } from './small-codec-helpers.ts'
import { bytes, makePsd, type PsdCompression, u16, u32 } from './support/make-psd.ts'

const width = 6
const height = 5
const plane = (depth: number, seed: number) =>
  Uint8Array.from({ length: (width * height * depth) / 8 }, (_, i) => (i * seed) & 255)

const file = (depth: 8 | 16, compression: PsdCompression, big: boolean) =>
  makePsd({
    width,
    height,
    depth,
    compression,
    big,
    planes: [1, 2, 3, 5].map((seed) => plane(depth, seed)),
    transparent: true,
    resources: [[1005, new Uint8Array(16)]],
    layers: [
      {
        name: 'layer',
        width,
        height,
        channels: [-1, 0, 1, 2, -2].map((id) => [id, plane(depth, id + 7)] as const),
        mask: bytes(...[0, 0, height, width].map(u32), 0, 0, 0, 0),
        blocks: [
          ['lfx2', bytes(u32(0), u32(16), u32(0), u32(4), 'null', u32(1))],
          ['TySh', bytes(new Uint8Array(56), u32(0), u32(4), 'null', u32(1))],
        ],
      },
    ],
  })

/** A result, or an error that this library made. */
async function endsWell(input: Uint8Array, wanted: number): Promise<boolean> {
  try {
    const { datasetCount = 1, layers } = await inspect(input)
    if (layers) expect(layers.items.length).toBeLessThanOrEqual(40)
    await convert(input, { format: 'png', dataset: Math.min(wanted, datasetCount - 1) })
    return true
  } catch (error) {
    if (!(error instanceof ImageError)) throw error
    return false
  }
}

it('ends 512 damaged files in a picture or an ImageError', async () => {
  const originals = [
    file(8, 0, false),
    file(8, 1, false),
    file(16, 2, false),
    file(16, 3, true),
    file(8, 1, true),
    new Uint8Array(await readFile('tests/fixtures/psd/transparentbg-gimp.psd')),
  ]
  for (const original of originals)
    for (const dataset of [0, 1]) expect(await endsWell(original, dataset)).toBe(true)
  let state = 1
  const random = (below: number) => {
    state = Math.imul(state ^ (state >>> 15), 2_246_822_519) + 3_266_489_917
    return (state >>> 0) % below
  }
  let slowest = 0
  let refused = 0
  for (let round = 0; round < 512; round++) {
    const original = originals[round % originals.length] ?? new Uint8Array()
    let input = original.slice()
    if (round % 4 === 0) input = input.slice(0, random(input.length))
    else {
      // The numbers that matter are in the first part of the file.
      const reach = round % 4 === 1 ? 400 : input.length
      for (let edits = 1 + random(4); edits > 0; edits--) {
        const at = random(Math.min(reach, input.length))
        if (round % 4 === 3)
          input.set(
            u32([0, 0xffffffff, 0x7fffffff, 0x10000][random(4)] ?? 0).subarray(
              0,
              input.length - at,
            ),
            at,
          )
        else input[at] = random(256)
      }
    }
    const start = performance.now()
    if (!(await endsWell(input, (round >> 2) % 2))) refused++
    slowest = Math.max(slowest, performance.now() - start)
  }
  expect(slowest).toBeLessThan(2_000)
  expect(refused).toBeGreaterThan(100)
})

const small = { width: 4, height: 2, planes: [0, 1, 2].map(() => new Uint8Array(8)) }
const layerFile = (left: number, top: number, w: number, h: number) =>
  makePsd({
    ...small,
    layers: [
      {
        name: 'far',
        left,
        top,
        width: w,
        height: h,
        channels: [0, 1, 2].map((id) => [id, new Uint8Array(0)] as const),
      },
    ],
  })

it('refuses layers with impossible places and still opens the merged picture', async () => {
  for (const input of [
    layerFile(0, 0, 0x7fffffff, 0x7fffffff),
    layerFile(-0x80000000, -0x80000000, 0x7fffffff, 100),
    layerFile(5, 5, -3, -3),
  ]) {
    expect((await convert(input, { format: 'png' })).width).toBe(4)
    await expect(convert(input, { format: 'png', dataset: 1 })).rejects.toBeInstanceOf(ImageError)
  }
})

it('offers no layers of a black and white picture', async () => {
  const layer = {
    name: 'a',
    width: 8,
    height: 2,
    channels: [-1, 0].map((id) => [id, new Uint8Array(2)] as const),
  }
  const planes = [new Uint8Array(2)]
  const input = makePsd({ width: 8, height: 2, mode: 'bitmap', depth: 1, planes, layers: [layer] })
  expect((await inspect(input)).datasetCount).toBe(1)
  expect((await convert(input, { format: 'png' })).width).toBe(8)
})

it('refuses rows that unpack to more or less than the width', async () => {
  const good = makePsd({ ...small, compression: 1 })
  // Six rows of two bytes each: a run of four zeros.
  const rows = good.length - 12
  for (const count of [0, 128, 253 - 1, 253 + 1, 3]) {
    const input = good.slice()
    input[rows] = count
    await expect(decodeFixture(psdCodec, input), `${count}`).rejects.toBeInstanceOf(ImageError)
  }
  expect((await decodeFixture(psdCodec, good)).pixels).toHaveLength(24)
})

it('refuses lengths that go past the file, and too many layers', async () => {
  const good = layerFile(0, 0, 4, 2)
  // Header, palette and resources take 34 bytes. Then the length of the layers.
  const long = good.slice()
  long.set(u32(0x7fffffff), 34)
  await expect(inspect(long)).resolves.toMatchObject({
    status: expect.not.stringMatching('^open$'),
  })
  const many = good.slice()
  many.set(u16(0x7fff), 42)
  const report = await inspect(many)
  expect(report.message).toContain('The layers cannot be listed')
  expect((await convert(many, { format: 'png' })).width).toBe(4)
})

it('bounds 512 damaged ZIP streams in the merged picture', async () => {
  const sample = makePsd({
    width: 32,
    height: 32,
    compression: 2,
    separate: true,
    planes: [1, 2, 3].map((n) => Uint8Array.from({ length: 1024 }, (_, i) => (i >> 5) * n)),
  })
  let seed = 152
  let rejected = 0
  const check = async () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    const input = sample.slice()
    const at = 40 + (seed % (input.length - 40))
    input[at] = (input[at] ?? 0) ^ (1 << (seed >>> 29))
    try {
      await decodeFixture(psdCodec, input)
    } catch (e) {
      if (!(e instanceof ImageError)) throw e
      rejected++
    }
  }
  // Keep up to four short zlib reads in flight.
  for (let batch = 0; batch < 128; batch++) await Promise.all([check(), check(), check(), check()])
  expect(rejected).toBeGreaterThan(400)
}, 3000)

it('gives the reason of the signal when a read is cancelled inside ZIP data', async () => {
  // Noise, so that the packed bytes need more than one read.
  const noise = (seed: number) =>
    Uint8Array.from({ length: 600 * 600 }, () => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
      return seed >>> 24
    })
  const data = makePsd({
    width: 600,
    height: 600,
    compression: 2,
    planes: [noise(1), noise(2), noise(3)],
  })
  const control = new AbortController()
  const reason = new Error('Closed by the person')
  const source = {
    size: data.length,
    async read(offset: number, length: number) {
      if (offset > 100_000) control.abort(reason)
      return data.slice(offset, offset + length)
    },
  }
  await expect(convert(source, { format: 'png' }, { signal: control.signal })).rejects.toBe(reason)
})
