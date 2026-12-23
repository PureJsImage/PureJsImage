import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { discover } from '../src/inspect/discover.ts'
import { withInput } from '../src/inspect/inspect.ts'
import type { PixelBlock } from '../src/pixel.ts'
import { ForwardRows } from '../src/scientific/forward-rows.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { hasStableSourceBuffers, type ImageSource, stableSourceBuffers } from '../src/source.ts'
import { smallTiff } from './helpers/small-tiff.ts'
import { middlePlane, readArea } from './helpers/stored-tiles.ts'

const [width, height] = [600, 600]
// Three bright squares on a dark ground.
const samples = Uint16Array.from({ length: width * height }, (_, i) => {
  const [x, y] = [i % width, Math.floor(i / width)]
  return x % 200 > 80 && x % 200 < 120 && y > 290 && y < 330 ? 9000 : 100
})

const stored = (littleEndian: boolean) => {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < samples.length; i++) view.setUint16(i * 2, samples[i] ?? 0, littleEndian)
  return bytes
}

function fits() {
  const cards = [
    'SIMPLE  =                    T',
    'BITPIX  =                   16',
    'NAXIS   =                    2',
    `NAXIS1  = ${String(width).padStart(20)}`,
    `NAXIS2  = ${String(height).padStart(20)}`,
    'END',
  ]
  const size = Math.ceil((2880 + samples.length * 2) / 2880) * 2880
  const file = new Uint8Array(size)
  file.set(
    Buffer.from(
      cards
        .map((card) => card.padEnd(80))
        .join('')
        .padEnd(2880),
    ),
  )
  file.set(stored(false), 2880)
  return file
}

function npy() {
  const text = `{'descr': '<u2', 'fortran_order': False, 'shape': (${height}, ${width}), }`
  const header = `\x93NUMPY\x01\x00\x76\x00${text.padEnd(117)}\n`
  return Buffer.concat([Buffer.from(header, 'latin1'), stored(true)])
}

const counted = (bytes: Uint8Array) => {
  const source = {
    size: bytes.length,
    reads: 0,
    bytes: 0,
    async read(offset: number, length: number) {
      const part = bytes.slice(offset, offset + length)
      source.reads++
      source.bytes += part.length
      return part
    },
  }
  return source
}

describe('uncompressed rows', () => {
  it.each([
    ['a.fits', fits, {}],
    ['a.npy', npy, { axes: ['axis1', 'axis0'] as const }],
  ])(
    '%s is read once and in large parts by blur, threshold and objects',
    async (name, make, select) => {
      const file = make()
      const source = counted(file)
      const image = await openImage(source, { name, ...select })
      const table = await image.blur({ sigma: 2 }).threshold({ above: 5000 }).objects().table()
      expect(table.rowCount).toBe(3)
      expect(source.bytes).toBeLessThan(3 * file.length)
      expect(source.reads).toBeLessThan(40)
    },
  )
})

it.each([false, true])(
  'one TIFF strip is read once for windows from top to bottom (deflate: %s)',
  async (deflate) => {
    // Noise, so that the compressed strip does not fit into the buffers of a reader.
    let seed = 1
    const samples = Uint8Array.from({ length: 1024 * 768 * 2 }, () => {
      seed = (seed * 48271) % 2147483647
      return seed >> 8
    })
    const file = smallTiff({ width: 1024, height: 768, bytesPerSample: 2, deflate, samples })
    const source = counted(file)
    const document = await tiffReader.open({ primary: { id: 'file', name: 'a.tif', source } })
    const dataset = await document.openDataset(document.datasets[0]?.id ?? '')
    const seen: Uint8Array[] = []
    source.bytes = 0
    for (let y = 0; y < 768; y += 64) {
      const area = { x: 0, y, width: 1024, height: 64 }
      seen.push((await readArea(dataset, middlePlane(dataset, ['x', 'y']).plane, area)).data)
    }
    expect(Buffer.concat(seen).equals(samples)).toBe(true)
    expect(source.bytes).toBeLessThan(1.1 * file.length)
  },
)

describe('rows of a decoder that only moves down', () => {
  const rows = 40
  /** Gives blocks of seven rows whose samples are the row number. */
  function decoder() {
    const started: number[] = []
    let open = 0
    let released = 0
    const start = async function* (top: number, signal: AbortSignal): AsyncGenerator<PixelBlock> {
      started.push(top)
      open++
      try {
        for (let y = top; y < rows; y += 7) {
          signal.throwIfAborted()
          const height = Math.min(7, rows - y)
          const data = Uint8Array.from({ length: height * 2 }, (_, i) => y + (i >> 1))
          const release = () => {
            released++
          }
          yield { x: 0, y: y - top, width: 2, height, stride: 2, data, format: 'gray8', release }
        }
      } finally {
        open--
      }
    }
    return { started, start, open: () => open, released: () => released }
  }
  async function read(
    forward: ForwardRows<PixelBlock>,
    { start }: ReturnType<typeof decoder>,
    y: number,
    height: number,
    signal?: AbortSignal,
    key = 'plane',
    alone?: number,
  ) {
    const seen: number[] = []
    const area = { y, height, ...(signal ? { signal } : {}) }
    for await (const block of forward.read(key, area, rows, start, alone)) {
      expect(block.y).toBe(y + seen.length)
      for (let row = 0; row < block.height; row++) {
        expect(block.data[row * block.stride]).toBe(block.data[row * block.stride + 1])
        seen.push(block.data[row * block.stride] ?? -1)
      }
      block.release?.()
    }
    expect(seen).toEqual(Array.from({ length: height }, (_, i) => y + i))
  }

  it('continues below the last read, also in the middle of a block and after a gap', async () => {
    const forward = new ForwardRows<PixelBlock>()
    const source = decoder()
    for (const [y, height] of [
      [3, 4],
      [7, 10],
      [17, 1],
      [18, 2],
      [27, 13],
    ] as const)
      await read(forward, source, y, height)
    expect(source.started).toEqual([3])
    // The last row was read, so nothing stays open.
    expect(source.open()).toBe(0)
    expect(source.released()).toBe(6)
  })

  it('starts at the row that is read when that skips a tile that can be decoded alone', async () => {
    const forward = new ForwardRows<PixelBlock>()
    const source = decoder()
    // Tiles of eight rows. The read at 17 is in the tile below the last one, and 32 skips one.
    for (const [y, height] of [
      [0, 9],
      [17, 3],
      [32, 8],
    ] as const)
      await read(forward, source, y, height, undefined, 'plane', 8)
    expect(source.started).toEqual([0, 32])
  })

  it('starts again for a row further up and for another plane', async () => {
    const forward = new ForwardRows<PixelBlock>()
    const source = decoder()
    await read(forward, source, 0, 10)
    await read(forward, source, 9, 4)
    await read(forward, source, 13, 4, undefined, 'other')
    expect(source.started).toEqual([0, 9, 13])
    expect(source.open()).toBe(1)
  })

  it('gives two reads at the same time their own decoder', async () => {
    const forward = new ForwardRows<PixelBlock>()
    const source = decoder()
    await Promise.all([read(forward, source, 0, 20), read(forward, source, 20, 10)])
    expect([...source.started].sort((a, b) => a - b)).toEqual([0, 20])
    expect(source.open()).toBe(1)
  })

  it('closes the decoder of a cancelled read, and a cancelled signal of an earlier read is harmless', async () => {
    const forward = new ForwardRows<PixelBlock>()
    const source = decoder()
    const first = new AbortController()
    await read(forward, source, 0, 5, first.signal)
    first.abort()
    await read(forward, source, 5, 5)
    expect(source.started).toEqual([0])
    const second = new AbortController()
    second.abort()
    await expect(read(forward, source, 20, 15, second.signal)).rejects.toThrow()
    expect(source.open()).toBe(0)
    await read(forward, source, 20, 5)
    expect(source.started).toEqual([0, 20])
  })
})

it('a session tells readers whether the bytes of a read stay valid', async () => {
  const bytes = PNG.sync.write(new PNG({ width: 2, height: 2 }))
  const kept = async (input: ImageSource) =>
    withInput(
      input,
      {},
      async ({ opened }) => {
        if (opened.kind !== 'image') throw new Error('Expected a picture')
        return hasStableSourceBuffers(opened.source)
      },
      discover,
    )
  expect(await kept({ ...counted(bytes), [stableSourceBuffers]: true } as ImageSource)).toBe(true)
  // This source may fill the same buffer again for the next read.
  expect(await kept(counted(bytes))).toBe(false)
})
