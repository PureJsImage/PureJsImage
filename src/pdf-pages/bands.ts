import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import { bound } from '../readers/pdf/syntax.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../scientific/dataset.ts'
import { Turns } from '../turns.ts'
import { sample } from './pictures.ts'
import { type Clip, clipBand, type Mark, Scanner } from './scan.ts'

function composite(
  mark: Mark,
  area: Area,
  box: Area,
  mask: Uint8Array,
  clip: Uint8Array,
  clipped: Area,
  out: Uint8Array,
) {
  const { picture, color, opacity } = mark
  for (let y = box.y, k = 0; y < box.y + box.height; y++) {
    let p = (y - area.y) * area.width + box.x - area.x
    let c = (y - clipped.y) * clipped.width + box.x - clipped.x
    for (let x = box.x; x < box.x + box.width; x++, p++, c++, k++) {
      let a = Number(mask[k]) * opacity
      if (mark.clip) a *= Number(clip[c]) / 255
      if (!a) continue
      const rgb = picture ? sample(picture, x + 0.5, y + 0.5, color) : color
      if (picture) a *= (rgb >>> 24) / 255
      const at = 3 * p
      if (a === 255) {
        out[at] = rgb >> 16
        out[at + 1] = rgb >> 8
        out[at + 2] = rgb
      } else {
        const b = 255 - a
        out[at] = Math.round((Number(out[at]) * b + ((rgb >> 16) & 255) * a) / 255)
        out[at + 1] = Math.round((Number(out[at + 1]) * b + ((rgb >> 8) & 255) * a) / 255)
        out[at + 2] = Math.round((Number(out[at + 2]) * b + (rgb & 255) * a) / 255)
      }
    }
  }
}

export async function bands(
  list: Mark[],
  region: Area,
  background: number,
  space: number,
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
      const scanner = new Scanner(width, rows)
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
        // The part of the band that the last clip leaves visible.
        let visible: Area | undefined
        scanner.spend(list.length)
        for (const mark of list) {
          if (mark.shape.bottom <= area.y || mark.shape.top >= area.y + count) continue
          if (painter && (mark.group || mark.soft || mark.blend)) {
            painter.draw(mark, { area, rgb: data }, space)
            previous = undefined
            if (turns.due) await turns.next()
            continue
          }
          if (mark.clip && previous !== mark.clip) {
            visible = scanner.within(mark.clip, area)
            if (visible) clipBand(scanner, mark.clip, visible, mask, clip)
            previous = mark.clip
          }
          const inside = mark.clip ? visible : area
          const box = inside && scanner.scan(mark.shape, inside, mask)
          if (box) composite(mark, area, box, mask, clip, inside, data)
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
