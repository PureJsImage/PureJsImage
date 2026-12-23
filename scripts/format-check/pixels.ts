import type { ImageCodec } from '../../src/codec.ts'
import { ImageError } from '../../src/errors.ts'
import { defaultImageLimits } from '../../src/limits.ts'
import { pixelBytesPerPixel } from '../../src/pixel.ts'
import { rasterSampleBytes } from '../../src/raster.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import type { ScientificReader } from '../../src/scientific/reader.ts'
import { MemorySource } from '../../src/source.ts'

interface Box {
  x: number
  y: number
  width: number
  height: number
}
interface Block {
  width: number
  height: number
  stride: number
  data: Uint8Array
}
export interface Plane {
  name: string
  width: number
  height: number
  level: number
  depth: number
  type: string
  read: (box?: Box) => AsyncIterable<Block>
}
export type Reader = (file: Uint8Array) => AsyncIterable<Plane>

export async function* picture(codec: ImageCodec, file: Uint8Array) {
  const decoder = await codec.createDecoder?.(new MemorySource(file), defaultImageLimits)
  if (!decoder) throw Error('Choose a codec with a decoder.')
  const { width, height, pixelFormat } = decoder
  yield {
    name: codec.format,
    width,
    height,
    level: 0,
    type: pixelFormat,
    depth: pixelBytesPerPixel(pixelFormat),
    read: (box?: Box) => decoder.decode(box),
  }
}

export function* planes(ds: ScientificDataset, name: string) {
  const { axes, sampleType, components, levels } = ds.descriptor
  const axis = axes[2]
  for (const { level, axisLengths } of levels ?? [{ level: 0, axisLengths: axes }]) {
    const width = axisLengths[0]?.length,
      height = axisLengths[1]?.length
    if (!width || !height) throw Error('Missing plane dimensions')
    for (let index = 0; index < (axis?.length ?? 1); index++) {
      const fixedIndices = axis ? [{ axisId: axis.id, index }] : []
      const label = axis?.kind === 'channel' ? axis.entries?.[index]?.name : undefined
      yield {
        name: label ?? name,
        width,
        height,
        level,
        type: sampleType,
        depth: rasterSampleBytes(sampleType) * components.length,
        read: (box?: Box) =>
          ds.readPlane({ displayAxes: ['x', 'y'], fixedIndices, resolutionLevel: level, ...box }),
      }
    }
  }
}
export async function* scientific(reader: ScientificReader, file: Uint8Array) {
  const doc = await reader.open({ primary: { id: 'input', source: new MemorySource(file) } })
  try {
    for (const item of doc.datasets) yield* planes(await doc.openDataset(item.id), item.id)
  } finally {
    await doc.close?.()
  }
}

export function regions(width: number, height: number, seed = 4381): Box[] {
  function pick(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 4294967296) * n)
  }
  return Array.from({ length: 5 }, (_, i) => {
    const w = 1 + pick(Math.min(73, width)),
      h = 1 + pick(Math.min(59, height))
    const x = i === 0 ? 0 : i === 1 ? width - w : pick(width - w + 1)
    const y = i === 0 ? 0 : i === 1 ? height - h : pick(height - h + 1)
    return { x, y, width: w, height: h }
  })
}

export async function rows(p: Plane, box?: Box) {
  const { width, height } = box ?? p
  const stride = width * p.depth
  if (stride * height > 192 * 1024 * 1024)
    throw Error('Plane exceeds 192 MiB. Choose a smaller file.')
  const bytes = new Uint8Array(stride * height)
  let at = 0
  for await (const b of p.read(box)) {
    if (
      b.width !== width ||
      b.stride < stride ||
      b.height < 1 ||
      b.data.length < (b.height - 1) * b.stride + stride ||
      at + b.height * stride > bytes.length
    )
      throw Error('Unexpected pixel block dimensions')
    for (let y = 0; y < b.height; y++) {
      bytes.set(b.data.subarray(y * b.stride, y * b.stride + stride), at)
      at += stride
    }
  }
  if (at !== bytes.length) throw Error('Missing rows')
  return bytes
}
export async function checkRegions(p: Plane, full: Uint8Array) {
  for (const box of regions(p.width, p.height)) {
    const crop = await rows(p, box)
    const stride = box.width * p.depth
    for (let y = 0; y < box.height; y++) {
      const at = ((y + box.y) * p.width + box.x) * p.depth
      for (let i = 0; i < stride; i++)
        if (crop[y * stride + i] !== full[at + i])
          throw Error(
            `${p.name} level ${p.level} differs at ${box.x + Math.floor(i / p.depth)},${box.y + y}`,
          )
    }
  }
}
export async function scan(
  file: Uint8Array,
  read: Reader,
  visit?: (p: Plane, data: Uint8Array) => Promise<void>,
) {
  const hashes: string[] = []
  try {
    for await (const p of read(file)) {
      const bytes = await rows(p)
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('')
      hashes.push([p.name, p.width, p.height, p.level, p.type, hash].join('/'))
      if (visit) await visit(p, bytes)
    }
    return { hashes, error: '', code: '' }
  } catch (e) {
    return {
      hashes,
      error: e instanceof Error ? e.message : String(e),
      code: e instanceof ImageError ? e.code : 'ERROR',
    }
  }
}
