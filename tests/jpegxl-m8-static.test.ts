import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { jpegxlCodec } from '../src/codecs/jpegxl.ts'
import { utf8Text } from '../src/codecs/plain-text.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'

it.each([
  [
    'modular-ycbcr-noise',
    16,
    12,
    'rgb8',
    '01c588218d902ff274c8867a0e5ee8801098c25442a7ee739331f915e6b91177',
  ],
  [
    'modular-ycbcr-splines',
    16,
    12,
    'rgb8',
    'e6248dd1b0be8ff885427fffce701e2dc8f7742297e232149ee6d4af4665f519',
  ],
  // One group of 512 pixels has one stream of noise. It does not start again at x = 256.
  [
    'modular-ycbcr-noise-wide',
    300,
    8,
    'rgb8',
    '270df4b803d3d0b98c1203a36bef3e3b6ad9973c02807b33f8066b4cac35b775',
  ],
  ['noise', 500, 606, 'rgb8', '50b76ffd2232cfa321d5c64bdee5d8a19dd7b8f8aaa26498825c00fa23ef69a1'],
  [
    'opsin-inverse',
    500,
    606,
    'rgb8',
    'b4b892161840e247ab148a3f84e4c0324838dc3c11af47c03bbde8a5eec28bef',
  ],
  [
    'custom-upsampling',
    800,
    600,
    'rgba8',
    '5f39191865cd4cc0aa0a689b563f16065f8c4014549b65d402e6b1df7d72b549',
  ],
  [
    'custom-filters-lossless',
    32,
    24,
    'rgb8',
    '0bd3c217c06147acf5c03fff3b9ed0a78ccf4a59fbf8b98567c677c65a1b16ea',
  ],
  [
    'custom-filters-lossy',
    32,
    24,
    'rgb8',
    'bdc8edd263adc2cd8507facabb75c281d049156d4275a43f7ebeba1c8ec2011b',
  ],
  [
    'modular-ycbcr-444',
    16,
    12,
    'rgb8',
    '158d281e29bd5ed150afc4f89702c75e2182acb89989b8ae0fb1a1878c4e9d40',
  ],
  [
    'modular-ycbcr-422',
    16,
    12,
    'rgb8',
    '531c5dd70e19bd35ab282dbcf34dd4a2008b4d61f5b4dce782e475cf459feb29',
  ],
  [
    'modular-ycbcr-420',
    16,
    12,
    'rgb8',
    '39597aa508ade00ab2f8d0ff8041c85c4cb33f99db03ea5d59853ea44b6119d8',
  ],
  [
    'noise-upsampling',
    32,
    24,
    'rgb8',
    'e6fa8f904479d21a2cd260d6670a300e3c1f0f9d9d49433ff256ce853f847fe0',
  ],
  [
    'modular-upsampling',
    64,
    64,
    'rgba8',
    'e1b6a61465dbf01691f3bd2eb7097b638fd7dd0220658e442267d3b1425cd195',
  ],
])(
  'preserves independently qualified %s reconstruction',
  async (name, width, height, format, expected) => {
    const input = await readFile(
      new URL(
        `./fixtures/jpegxl/${name === 'modular-upsampling' ? 'm8-native' : 'm8-static'}/${name}.jxl`,
        import.meta.url,
      ),
    )
    const decoder = await jpegxlCodec.createDecoder?.(new MemorySource(input), defaultImageLimits, {
      colorOutput: 'srgb',
      frame: 0,
    })
    if (!decoder) throw new Error('JPEG XL decoder unavailable')
    expect([decoder.width, decoder.height, decoder.pixelFormat]).toEqual([width, height, format])
    const hash = createHash('sha256')
    for await (const block of decoder.decode()) {
      try {
        hash.update(block.data)
      } finally {
        block.release?.()
      }
    }
    expect(hash.digest('hex')).toBe(expected)
  },
)

it('reads the names in a file without TextDecoder', async () => {
  const input = await readFile(
    new URL('./fixtures/jpegxl/m8-static/custom-filters-lossless.jxl', import.meta.url),
  )
  const layer = 'Ebene für 日本 𠀀'
  const encoded = new TextEncoder().encode(layer)
  vi.stubGlobal('TextDecoder', undefined)
  try {
    const decoder = await jpegxlCodec.createDecoder?.(new MemorySource(input), defaultImageLimits, {
      frame: 0,
    })
    expect(decoder?.width).toBe(32)
    expect(utf8Text(encoded)).toBe(layer)
    // A damaged name still fails.
    expect(() => utf8Text(encoded.subarray(0, -1))).toThrow(URIError)
  } finally {
    vi.unstubAllGlobals()
  }
})
