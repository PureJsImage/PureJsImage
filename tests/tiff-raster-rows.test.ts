import { describe, expect, it } from 'vitest'
import { openTiffDocument } from '../src/codecs/tiff.ts'
import { MemorySource } from '../src/source.ts'
import { pixelsOf } from './helpers/engine-job.ts'
import { type SmallTiff, smallTiff, smallTiffSamples } from './helpers/small-tiff.ts'

const picture = { width: 19, height: 41 }
const region = { x: 3, y: 5, width: 11, height: 35 }

/** The region as interleaved big-endian samples. */
async function rasterRegion(options: SmallTiff) {
  const document = await openTiffDocument(new MemorySource(smallTiff(options)))
  const decoder = await document.directories[0]?.createRasterDecoder()
  const { channels = 1, bytesPerSample: bytes } = options
  const output = new Uint8Array(region.width * region.height * channels * bytes)
  for await (const block of decoder?.decode(region) ?? []) {
    const { planar } = block.format
    for (let y = 0; y < block.height; y++)
      for (let x = 0; x < block.width; x++)
        for (let channel = 0; channel < channels; channel++) {
          const from = planar
            ? channel * (block.planeStride ?? 0) + y * block.stride + x * bytes
            : y * block.stride + (x * channels + channel) * bytes
          const to = ((block.y + y) * region.width + block.x + x) * channels + channel
          output.set(block.data.subarray(from, from + bytes), to * bytes)
        }
  }
  return output
}

function expectedRegion(options: SmallTiff) {
  const samples = smallTiffSamples(options)
  const pixel = (options.channels ?? 1) * options.bytesPerSample
  const output = new Uint8Array(region.width * region.height * pixel)
  for (let y = 0; y < region.height; y++) {
    const from = ((region.y + y) * picture.width + region.x) * pixel
    output.set(samples.subarray(from, from + region.width * pixel), y * region.width * pixel)
  }
  return output
}

describe('TIFF raster rows', () => {
  it.each([true, false])('copies every sample layout, little endian %s', async (littleEndian) => {
    for (const bytesPerSample of [1, 2, 4, 8] as const)
      for (const channels of [1, 3])
        for (const planar of channels > 1 ? [false, true] : [false])
          for (const layout of [
            { rowsPerStrip: 7 },
            { tile: [16, 16] },
            { deflate: true },
          ] as const) {
            const options = {
              ...picture,
              ...layout,
              bytesPerSample,
              channels,
              planar,
              littleEndian,
              sampleFormat: bytesPerSample === 8 ? 3 : 1,
            } as const
            expect(await rasterRegion(options), JSON.stringify(options)).toEqual(
              expectedRegion(options),
            )
          }
  })

  it('reads signed whole numbers of 64 bits exactly', async () => {
    const values = [-(2n ** 63n), 2n ** 63n - 1n, 2n ** 53n + 1n, -1n, 0n, -(2n ** 53n) - 1n]
    const view = new DataView(new ArrayBuffer(48))
    values.forEach((value, i) => {
      view.setBigInt64(8 * i, value)
    })
    const options = { width: 3, height: 2, bytesPerSample: 8, sampleFormat: 2 } as const
    for (const layout of [
      {},
      { littleEndian: false },
      { tile: [16, 16], deflate: true },
    ] as const) {
      const samples = new Uint8Array(view.buffer)
      const file = smallTiff({ ...options, ...layout, samples })
      const { data, sampleType } = await pixelsOf(file, [])
      expect(sampleType).toBe('int64')
      expect(data).toEqual(BigInt64Array.from(values))
    }
  })
})
