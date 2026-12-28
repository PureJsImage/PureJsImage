import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import { bound } from '../readers/pdf/syntax.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../scientific/dataset.ts'
import { Turns } from '../turns.ts'
import type { Room } from './path.ts'
import { pictureRows } from './sampler.ts'
import { type Clip, clipBand, extent, type Mark, Scanner } from './scan.ts'

function composite(
  mark: Mark,
  area: Area,
  box: Area,
  { from, to }: Scanner,
  mask: Uint8Array,
  clip: Uint8Array,
  clipped: Area | undefined,
  out: Uint8Array,
) {
  const { picture, color, opacity } = mark
  const rows = picture && pictureRows(picture, box.x, box.width, color)
  let r = color >> 16,
    g = (color >> 8) & 255,
    b = color & 255
  let count = 0
  for (let j = 0; j < box.height; j++) {
    const y = box.y + j,
      start = Number(from[j]),
      end = Number(to[j])
    if (start >= end) continue
    count += end - start
    const line = rows?.(y)
    let k = j * box.width + start
    let at = 3 * ((y - area.y) * area.width + box.x - area.x + start)
    let c = clipped ? (y - clipped.y) * clipped.width + box.x - clipped.x + start : 0
    for (let i = start; i < end; i++, at += 3, c++, k++) {
      if (!mask[k]) continue
      let a = Number(mask[k]) * opacity
      if (clipped) a *= Number(clip[c]) / 255
      if (line) {
        const rgb = Number(line[i])
        a *= (rgb >>> 24) / 255
        r = (rgb >> 16) & 255
        g = (rgb >> 8) & 255
        b = rgb & 255
      }
      if (a === 255) {
        out[at] = r
        out[at + 1] = g
        out[at + 2] = b
      } else if (a) {
        const w = 255 - a
        out[at] = Math.round((Number(out[at]) * w + r * a) / 255)
        out[at + 1] = Math.round((Number(out[at + 1]) * w + g * a) / 255)
        out[at + 2] = Math.round((Number(out[at + 2]) * w + b * a) / 255)
      }
    }
  }
  return count
}

export async function bands(
  list: Mark[],
  region: Area,
  background: number,
  { left: space, steps, painted }: Room,
  signal?: AbortSignal,
): Promise<ScientificDataset> {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', name: 'X', kind: 'space', length: region.width, coordinates: { type: 'index' } },
      { id: 'y', name: 'Y', kind: 'space', length: region.height, coordinates: { type: 'index' } },
    ],
    sampleType: 'uint8',
    components: [
      { id: 'r', name: 'Red', kind: 'red' },
      { id: 'g', name: 'Green', kind: 'green' },
      { id: 'b', name: 'Blue', kind: 'blue' },
    ],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const layers = list.some((m) => m.group || m.soft || m.blend)
    ? await import('./layers.ts')
    : undefined
  const extra = layers?.scratch(list) ?? 0
  const bytes = Math.min(4 << 20, space - 8 * (region.width + 2))
  bound(bytes >= region.width * (5 + extra) + 4)
  return {
    descriptor,
    async *readPlane(request) {
      const read = normalizeScientificPlaneReadRequest(descriptor, request)
      const { x, y, width, height } = read
      const abort = combineAbortSignals(signal, read.signal)
      throwIfAborted(abort)
      const turns = new Turns(abort)
      const rows = Math.min(height, Math.floor(bytes / (width * (5 + extra) + 4)))
      const scanner = new Scanner(width, rows, steps)
      scanner.work -= painted
      const mask = new Uint8Array(width * rows),
        clip = new Uint8Array(width * rows)
      const painter = layers && new layers.Painter(scanner, mask, clip)
      const space = new Uint8Array(width * rows * extra)
      let reusable: Uint8Array | undefined
      for (let start = 0; start < height; start += rows) {
        throwIfAborted(abort)
        if (turns.due) await turns.next()
        const count = Math.min(rows, height - start)
        const area = { x: x + region.x, y: y + region.y + start, width, height: count }
        const length = width * count * 3
        const data: Uint8Array = reusable?.subarray(0, length) ?? new Uint8Array(length)
        reusable = undefined
        let released = false
        if (background === 0xffffff) data.fill(255)
        else
          for (let p = 0; p < data.length; p += 3) {
            data[p] = background >>> 16
            data[p + 1] = background >>> 8
            data[p + 2] = background
          }
        let previous: Clip | undefined
        // The part of the band that the last clip leaves visible, and whether it hides more.
        let visible: Area | undefined,
          clipped = false
        scanner.spend(list.length)
        for (const [i, mark] of list.entries()) {
          if (mark.shape.bottom <= area.y || mark.shape.top >= area.y + count) continue
          if (painter && (mark.group || mark.soft || mark.blend)) {
            painter.draw(mark, { area, rgb: data }, space)
            previous = undefined
            if (turns.due) await turns.next()
            continue
          }
          if (mark.clip && previous !== mark.clip) {
            visible = scanner.bounds(extent(mark.clip), area)
            previous = mark.clip
            // A clip for one mark needs only the box of this mark.
            if (visible && list[i + 1]?.clip !== mark.clip) {
              visible = scanner.bounds(mark.shape, visible)
              previous = undefined
            }
            clipped = !!visible && clipBand(scanner, mark.clip, visible, mask, clip)
          }
          const inside = mark.clip ? visible : area
          const box = inside && scanner.scan(mark.shape, inside, mask)
          let painted = 0
          if (box)
            painted = composite(
              mark,
              area,
              box,
              scanner,
              mask,
              clip,
              mark.clip && clipped ? inside : undefined,
              data,
            )
          scanner.spend(painted / 2)
          if (turns.due) await turns.next()
        }
        yield {
          x,
          y: y + start,
          width,
          height: count,
          stride: width * 3,
          format: { sampleType: 'uint8', channels: 3, planar: false },
          data,
          release() {
            if (!released) reusable = data
            released = true
          },
        }
      }
    },
  }
}
