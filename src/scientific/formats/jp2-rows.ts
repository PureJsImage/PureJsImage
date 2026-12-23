import { componentValueAt, roundHalfAwayFromZero, tileSteps } from '../../codecs/jpeg2000-decode.ts'
import type { ParsedCodestream } from '../../codecs/jpeg2000-packets.ts'
import { type RasterBlock, rasterSampleBytes } from '../../raster.ts'
import { inTurns, Turns } from '../../turns.ts'

/** Undo the component transform before adding each unsigned component's midpoint.
 * Keep at most one tile row between reads. */
export async function* jp2Rows(
  bytes: Uint8Array,
  parsed: ParsedCodestream,
  sampleType: 'uint8' | 'uint16' | 'int16' | 'int32',
  scale: number,
  x: number,
  width: number,
  top: number,
  bottom: number,
  signal: AbortSignal | undefined,
): AsyncGenerator<RasterBlock> {
  const { size, tiles } = parsed
  const turns = new Turns(signal)
  const left = Math.ceil(size.xOrigin / scale)
  const first = Math.ceil(size.yOrigin / scale)
  const specs = size.components
  const channels = specs.length
  const format = { sampleType, channels, planar: false }
  const depth = rasterSampleBytes(sampleType)
  const stride = width * channels * depth
  const samples = new Float64Array(channels)
  const ranges = specs.map(({ precision, signed }) => {
    const half = 2 ** (precision - 1)
    return {
      half,
      offset: signed ? 0 : half,
      factor: precision < 8 && !signed ? 255 / (2 * half - 1) : 1,
    }
  })
  let index = 0
  while (index < tiles.length) {
    const start = tiles[index]
    if (!start) break
    const y0 = Math.max(top, Math.ceil(start.y0 / scale) - first)
    const y1 = Math.min(bottom, Math.ceil(start.y1 / scale) - first)
    const row = []
    while (index < tiles.length) {
      const tile = tiles[index]
      if (!tile || tile.y0 !== start.y0) break
      index++
      if (y0 >= y1) continue
      const x0 = Math.max(x, Math.ceil(tile.x0 / scale) - left)
      const x1 = Math.min(x + width, Math.ceil(tile.x1 / scale) - left)
      if (x0 >= x1) continue
      row.push({ x0, x1, ...(await inTurns(tileSteps(bytes, parsed, tile, scale), turns)) })
    }
    for (let y = y0; y < y1; y += 32) {
      if (turns.due) await turns.next()
      const height = Math.min(y1 - y, 32)
      const data = new Uint8Array(stride * height)
      const view = new DataView(data.buffer)
      for (const { x0, x1, tile, components } of row) {
        for (let j = 0; j < height; j++) {
          const ry = (first + y + j) * scale
          let target = j * stride + (x0 - x) * channels * depth
          for (let i = x0; i < x1; i++) {
            const rx = (left + i) * scale
            for (let c = 0; c < channels; c++) {
              const component = components[c]
              const spec = specs[c]
              if (component && spec) samples[c] = componentValueAt(component, spec, rx, ry)
            }
            if (tile.style.transformComponents) {
              const l = samples[0] ?? 0
              const u = samples[1] ?? 0
              const v = samples[2] ?? 0
              if (tile.style.reversible) {
                const g = l - Math.floor((u + v) / 4)
                samples[0] = g + v
                samples[1] = g
                samples[2] = g + u
              } else {
                samples[0] = l + 1.402 * v
                samples[1] = l - 0.34413 * u - 0.71414 * v
                samples[2] = l + 1.772 * u
              }
            }
            for (let c = 0; c < channels; c++) {
              const range = ranges[c]
              if (!range) continue
              const value =
                Math.max(
                  -range.half,
                  Math.min(range.half - 1, roundHalfAwayFromZero(samples[c] ?? 0)),
                ) + range.offset
              if (depth === 1) data[target] = Math.round(value * range.factor)
              else if (depth === 2) view.setUint16(target, Math.round(value * range.factor))
              else view.setInt32(target, Math.round(value * range.factor))
              target += depth
            }
          }
        }
      }
      yield { x, y: y - top, width, height, stride, format, data }
    }
  }
}
