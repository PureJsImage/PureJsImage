import type { EngineImage } from '../../engine/types.ts'
import type { Runs } from '../shared/runs.ts'
import type { Layout } from '../step.ts'
import { sourceArea, wholeArea } from '../step.ts'
import { Table } from '../table.ts'

function sizes({ from, to, object, count }: Runs) {
  const pixels = new Float64Array(count + 1)
  for (let run = 0; run < object.length; run++) {
    const i = object[run] ?? 0
    pixels[i] = (pixels[i] ?? 0) + (to[run] ?? 0) - (from[run] ?? 0)
  }
  return pixels
}

/** Objects that cover the same place: the shared pixels are more than half of all pixels of both. */
export function countMatches(a: Runs, b: Runs) {
  // Only objects that touch each other are counted.
  const shared = new Map<number, number>()
  const pairs = b.count + 1
  for (let y = 0; y < a.height; y++) {
    const endA = a.first[y + 1] ?? 0
    const endB = b.first[y + 1] ?? 0
    for (let i = a.first[y] ?? 0, j = b.first[y] ?? 0; i < endA && j < endB; ) {
      const rightA = a.to[i] ?? 0
      const rightB = b.to[j] ?? 0
      const pixels = Math.min(rightA, rightB) - Math.max(a.from[i] ?? 0, b.from[j] ?? 0)
      if (pixels > 0) {
        const pair = (a.object[i] ?? 0) * pairs + (b.object[j] ?? 0)
        shared.set(pair, (shared.get(pair) ?? 0) + pixels)
      }
      if (rightA <= rightB) i++
      if (rightB <= rightA) j++
    }
  }
  const sizeA = sizes(a)
  const sizeB = sizes(b)
  let matched = 0
  for (const [pair, pixels] of shared) {
    const all = (sizeA[Math.floor(pair / pairs)] ?? 0) + (sizeB[pair % pairs] ?? 0) - pixels
    if (2 * pixels > all) matched++
  }
  return matched
}

/** One row. `with` is taken as right: an object that only this image has is extra. */
export function matchTable(a: Runs, b: Runs, image: EngineImage, layout: Layout) {
  const matched = countMatches(a, b)
  const { x, y, width, height } = sourceArea(layout, wholeArea(image))
  const all = a.count + b.count
  const row = {
    objects: a.count,
    matched,
    missed: b.count - matched,
    extra: a.count - matched,
    f1: all ? (2 * matched) / all : Number.NaN,
  }
  return new Table(
    1,
    [
      ...Object.entries({ x, y, width, height }).map(([name, value]) => ({
        name,
        values: Float64Array.of(value),
        unit: 'pixel',
      })),
      ...Object.entries(row).map(([name, value]) => ({ name, values: Float64Array.of(value) })),
    ],
    [layout.axes[0].id, layout.axes[1].id],
  )
}
