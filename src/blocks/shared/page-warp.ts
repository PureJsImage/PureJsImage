import { blankTile } from '../../engine/tile.ts'
import type { Area, EngineValue, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { Matrix } from '../../locate/fit.ts'
import {
  type Context,
  derived,
  given,
  ownImage,
  pictureLayout,
  type Step,
  withoutObjects,
} from '../step.ts'
import type { Finding } from './findings.ts'
import { paper, samples } from './page.ts'

export class Warp {
  readonly matrix: Matrix | undefined
  readonly finding: Finding
  constructor(finding: Finding, matrix?: Matrix) {
    this.finding = finding
    this.matrix = matrix
  }
}

// A projective map with a positive denominator takes straight edges to straight edges.
function bounds(area: Area, width: number, height: number, m: Matrix) {
  const { a, b, c, d, tx, ty, g = 0, h = 0 } = m
  let left = width,
    top = height,
    right = 0,
    bottom = 0
  for (const x of [area.x, area.x + area.width])
    for (const y of [area.y, area.y + area.height]) {
      const z = 1 + g * x + h * y
      const u = (a * x + b * y + tx) / z,
        v = (c * x + d * y + ty) / z
      left = Math.min(left, u)
      top = Math.min(top, v)
      right = Math.max(right, u)
      bottom = Math.max(bottom, v)
    }
  const x = Math.max(0, Math.floor(left) - 1),
    y = Math.max(0, Math.floor(top) - 1)
  const wide = Math.min(width, Math.ceil(right) + 1) - x
  const tall = Math.min(height, Math.ceil(bottom) + 1) - y
  if (wide <= 0 || tall <= 0) return { x: 0, y: 0, width: 0, height: 0 }
  if (wide * tall > Math.max(1024 * 1024, 16 * area.width * area.height))
    throw invalidInput(
      'This tile spans too much of the page. Choose corners with less perspective.',
    )
  return { x, y, width: wide, height: tall }
}

function render(area: Area, tile: Tile, step: Step, m: Matrix, white: number) {
  const { width, height, channels } = step.image
  const output = blankTile(step.image, area)
  const data = samples(tile),
    out = samples(output)
  const { a, b, c, d, tx, ty, g = 0, h = 0 } = m
  const { stride } = tile
  for (let j = 0, k = 0; j < area.height; j++) {
    const y = area.y + j + 0.5
    const u = b * y + tx,
      v = d * y + ty,
      w = 1 + h * y
    for (let i = 0; i < area.width; i++) {
      const x = area.x + i + 0.5
      const z = 1 / (w + g * x)
      const sx = (a * x + u) * z - 0.5,
        sy = (c * x + v) * z - 0.5
      if (sx < 0 || sy < 0 || sx > width - 1 || sy > height - 1) {
        for (let ch = 0; ch < channels; ch++) out[k++] = white
        continue
      }
      const l = Math.floor(sx),
        t = Math.floor(sy)
      const dx = sx - l,
        dy = sy - t
      let at = (t - tile.y) * stride + (l - tile.x) * channels
      const right = l + 1 < width ? channels : 0,
        down = t + 1 < height ? stride : 0
      for (let ch = 0; ch < channels; ch++, at++) {
        const upper = (data[at] ?? 0) * (1 - dx) + (data[at + right] ?? 0) * dx
        const lower = (data[at + down] ?? 0) * (1 - dx) + (data[at + down + right] ?? 0) * dx
        out[k++] = upper + (lower - upper) * dy + 0.5
      }
    }
  }
  return output
}

export function warp(input: Step, key: string, context: Context, fit: EngineValue<Warp>): Step {
  const { image } = input
  const { width, height, type, kind, channels } = image
  const white = paper(input)
  const { map: _map, earlier: _earlier, ...rest } = withoutObjects(input)
  const found = derived(context, key + '/report', [fit], ([value]) => given(value, Warp).finding)
  return {
    ...rest,
    layout: pictureLayout(key, width, height),
    counted: [...(input.counted ?? []), { step: context.step, value: () => found }],
    notes: [...input.notes, 'Positions after ' + context.block + ' count pixels of the new page.'],
    image: ownImage(context, {
      key,
      width,
      height,
      type,
      kind,
      channels,
      place: { space: key, x: 0, y: 0, stepX: 1, stepY: 1 },
      inputs: [image],
      values: [fit],
      keep: true,
      needs(area, _i, values) {
        const m = values && given(values[0], Warp).matrix
        return m ? bounds(area, width, height, m) : area
      },
      compute(area, [tile], [value]) {
        if (!tile) throw invalidInput('There is no page to turn.')
        const { matrix } = given(value, Warp)
        return matrix ? render(area, tile, input, matrix, white) : tile
      },
    }),
  }
}
