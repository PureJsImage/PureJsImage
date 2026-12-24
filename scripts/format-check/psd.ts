import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PsdOpened } from '../../src/codecs/psd.ts'
import type { Plane } from './pixels.ts'

type Magick = (args: string[], input?: Buffer) => Buffer

// ImageMagick leaves CMYK inks on paper in the merged picture. Remove the
// paper before applying the profile. A layer already has straight inks.
function cmyk(path: string, p: Plane, profile: Buffer, magick: Magick) {
  const raw = magick([path, '-depth', '8', 'cmyka:-'])
  const count = p.width * p.height
  if (raw.length !== 5 * count) throw Error('Unexpected CMYK dimensions')
  const inks = Buffer.alloc(4 * count)
  for (let i = 0; i < count; i++) {
    const a = raw[5 * i + 4] ?? 0
    for (let c = 0; c < 4; c++) {
      const ink = raw[5 * i + c] ?? 0
      inks[4 * i + c] = a ? Math.min(255, Math.round((ink * 255) / a)) : ink
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'ink-'))
  try {
    const input = join(dir, 'input.icc'),
      output = join(dir, 'output.icc')
    writeFileSync(input, magick([path, 'icc:-']))
    writeFileSync(output, profile)
    const rgba = magick(
      [
        '-size',
        `${p.width}x${p.height}`,
        '-depth',
        '8',
        'cmyk:-',
        '-profile',
        input,
        '-profile',
        output,
        'rgba:-',
      ],
      inks,
    )
    for (let i = 0; i < count; i++) rgba[4 * i + 3] = raw[5 * i + 4] ?? 0
    return rgba
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function psdReference(
  path: string,
  sha: string,
  { file, adobe }: PsdOpened,
  p: Plane,
  profile: Buffer | undefined,
  magick: Magick,
) {
  const layer = p.name === 'layer'
  const source = `${path}[${layer ? 1 : 0}]`
  const mode = p.type.startsWith('gray') ? 'gray' : p.type.startsWith('rgba') ? 'rgba' : 'rgb'
  const depth = p.type.endsWith('16') ? '16' : '8'
  // GIMP 3.2.8 reads 16 opaque black pixels. The separate opacity is 128.
  if (layer && sha === '2ed49149deeffbccb89aebbf8c5a19dee12a864b17641c7bc03a89e957f3eaa8') {
    return { reader: 'GIMP', ref: Buffer.alloc(64, Buffer.from([0, 0, 0, 255])), max: 0, mean: 0 }
  }
  // GIMP reads this uniform background. ImageMagick returns all zeros for
  // the ZIP-predicted layer. GIMP gives 60539, 62142 and 64391 in sRGB.
  if (layer && sha === 'cd506872a4b1dc48bf7f64e10d321b99ea950c557cd3a83e303288e8ef6bf481') {
    return {
      reader: 'GIMP',
      ref: Buffer.alloc(150, Buffer.from('ec7bf2befb87', 'hex')),
      max: 32,
      mean: 8,
    }
  }
  // LittleCMS, TYPE_Lab_DBL to TYPE_RGB_16, D50, relative colorimetric,
  // no optimization. L=100*l/65535, a and b = sample/256 - 128.
  if (!layer && sha === '35f1727b45b73eb6191a726937f336c8ef6515992bd4913c80e67f46dbc5f12b') {
    const ref = Buffer.from(
      '099e0002b2b4ab2e000061aafff9003e0006ffffa52b0000ab2e000061aa09b20000b2b4ab2e000061aafff9003e0000fff9003e0000ab2e000061aa099e0002b2b4ab2b000061a8ffffa52d0000fff9003e0000ab2b000061a8099e0002b2b4',
      'hex',
    )
    return { reader: 'LittleCMS', ref, max: 36, mean: 10 }
  }
  if (!layer && profile && file.mode === 'cmyk' && p.type === 'rgba8')
    return { reader: 'ImageMagick', ref: cmyk(source, p, profile, magick), max: 5, mean: 0.1 }
  // Ask for the stored colors to round once after removing the white matte.
  if (!layer && adobe && !profile && file.mode === 'rgb' && p.type === 'rgba8') {
    const ref = magick(['-define', 'psd:alpha-unblend=off', source, '-depth', '8', 'rgba:-'])
    for (let i = 0; i < ref.length; i += 4) {
      const a = ref[i + 3] ?? 0
      if (!a || a === 255) continue
      for (let j = i; j < i + 3; j++) {
        const ink = 255 - (ref[j] ?? 0)
        ref[j] = Math.max(0, Math.round(255 - (255 * ink) / a))
      }
    }
    return { reader: 'ImageMagick', ref, max: 0, mean: 0 }
  }
  const ref = magick(
    [
      source,
      ...(profile ? ['-profile', 'icc:-'] : ['-colorspace', 'sRGB']),
      '-depth',
      depth,
      '-endian',
      'MSB',
      `${mode}:-`,
    ],
    profile,
  )
  const wide = depth === '16'
  return {
    reader: 'ImageMagick',
    ref,
    max: profile ? (wide ? 32 : 2) : 0,
    mean: profile ? (wide ? 8 : 0.5) : 0,
  }
}

export function alphaMatches(p: Plane, data: Uint8Array, ref: Uint8Array) {
  if (!p.type.startsWith('rgba')) return true
  const bytes = p.depth / 4
  for (let i = 0; i < data.length; i += p.depth)
    for (let j = 3 * bytes; j < p.depth; j++) if (data[i + j] !== ref[i + j]) return false
  return true
}
