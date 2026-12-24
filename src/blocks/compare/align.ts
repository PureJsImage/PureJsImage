import { blankTile } from '../../engine/tile.ts'
import type { Area, EngineImage, EngineValue, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { normalize } from '../../locate/features.ts'
import { inverse, type Matrix, point } from '../../locate/fit.ts'
import { type Location, match, type Picture } from '../../locate/match.ts'
import { type Context, colors, derived, given, ownImage, ownValue, type Step } from '../step.ts'

import { Plain, sameShape, straight } from './plain.ts'
import { sparsePage } from './sparse.ts'

class Overview {
  readonly plain: Plain | undefined
  readonly picture: Picture
  constructor(picture: Picture, plain: Plain | undefined) {
    this.plain = plain
    this.picture = picture
  }
}

function overview(context: Context, step: Step, check: false | 'same' | 'resized') {
  const { image } = step,
    rgb = colors(step).length === 3
  const scale = Math.min(1, 800 / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * scale)),
    height = Math.max(1, Math.round(image.height * scale))
  const dx = width / image.width,
    dy = height / image.height
  return ownValue(context, {
    key: `${image.key}/locate/${check}`,
    image,
    needs: [],
    block: 256,
    bytes: width * height * 17 + (check ? 200 : 0),
    begin() {
      const plain = check ? new Plain(step, check === 'resized') : undefined
      const sum = new Float64Array(width * height),
        count = new Float64Array(width * height)
      return {
        add(tile) {
          plain?.add(tile)
          for (let y = 0; y < tile.height; y++) {
            const top = (tile.y + y) * dy,
              bottom = Math.min(height, (tile.y + y + 1) * dy)
            for (let x = 0, j = y * tile.stride; x < tile.width; x++, j += tile.channels) {
              const v = rgb
                ? (77 * Number(tile.data[j]) +
                    150 * Number(tile.data[j + 1]) +
                    29 * Number(tile.data[j + 2])) /
                  256
                : Number(tile.data[j])
              if (!Number.isFinite(v)) continue
              // A pixel straddling a cell boundary contributes to both sides.
              // Assigning it to one cell shifts crops by a fraction of a pixel.
              const left = (tile.x + x) * dx,
                right = Math.min(width, (tile.x + x + 1) * dx)
              for (let row = Math.floor(top); row < bottom; row++) {
                const h = Math.min(row + 1, bottom) - Math.max(row, top)
                for (let column = Math.floor(left); column < right; column++) {
                  const weight = h * (Math.min(column + 1, right) - Math.max(column, left))
                  const i = row * width + column
                  sum[i] = Number(sum[i]) + weight * v
                  count[i] = Number(count[i]) + weight
                }
              }
            }
          }
        },
        finish() {
          for (let i = 0; i < sum.length; i++) sum[i] = Number(sum[i]) / Number(count[i])
          return new Overview(
            {
              data: normalize(sum),
              width,
              height,
              originalWidth: image.width,
              originalHeight: image.height,
            },
            plain,
          )
        },
      }
    },
  })
}

export class Alignment {
  readonly found: Location
  readonly sparse: boolean
  constructor(found: Location, sparse = false) {
    this.sparse = sparse
    this.found = found
  }
}

export function alignment(context: Context, key: string, a: Step, b: Step) {
  const check =
    a.image.width === b.image.width && a.image.height === b.image.height
      ? 'same'
      : sameShape(a.image, b.image)
        ? 'resized'
        : false
  return derived(
    context,
    key,
    [overview(context, a, check), overview(context, b, check)],
    ([one, two]) => {
      const p = given(one, Overview),
        q = given(two, Overview)
      if (q.plain && p.plain?.agrees(q.plain)) return new Alignment(straight(p.picture, q.picture))
      const found = match(p.picture, q.picture)
      if (found.answer === 'unclear') {
        const page = sparsePage(p.picture, q.picture)
        if (page) return new Alignment(page, true)
      }
      if (found.answer !== 'yes')
        throw invalidInput(
          `Cannot align these images (${found.answer}). ${found.reason} Include distinct marks across the page. If the images have the same size and already line up, omit align.`,
        )
      return new Alignment(found)
    },
  )
}

function box(m: Matrix, { x, y, width, height }: Area, image: EngineImage, border = 0): Area {
  const p = [
    point(m, x, y),
    point(m, x + width, y),
    point(m, x, y + height),
    point(m, x + width, y + height),
  ]
  const xs = p.map((v) => v.x),
    ys = p.map((v) => v.y)
  const left = Math.max(0, Math.floor(Math.min(...xs) + 0.00001) - border)
  const top = Math.max(0, Math.floor(Math.min(...ys) + 0.00001) - border)
  const right = Math.min(image.width, Math.ceil(Math.max(...xs) - 0.00001) + border)
  const bottom = Math.min(image.height, Math.ceil(Math.max(...ys) - 0.00001) + border)
  if (right <= left || bottom <= top) return { x: 0, y: 0, width: 0, height: 0 }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export const mapped = (fit: Location, area: Area, image: EngineImage, border = 0) =>
  box(fit.matrix, area, image, border)

/** Plan a scaled copy in place. Otherwise every tile appears to need only the first rows, so the
 * cache drops later rows of a forward decoder too soon. */
function planned(area: Area, from: EngineImage, to: EngineImage): Area {
  if (!sameShape(from, to))
    return {
      x: 0,
      y: 0,
      width: Math.min(to.width, area.width + 2),
      height: Math.min(to.height, area.height + 2),
    }
  const dx = to.width / from.width,
    dy = to.height / from.height
  const x = Math.max(0, Math.floor(area.x * dx) - 1),
    y = Math.max(0, Math.floor(area.y * dy) - 1)
  return {
    x,
    y,
    width: Math.min(to.width, Math.ceil((area.x + area.width) * dx) + 1) - x,
    height: Math.min(to.height, Math.ceil((area.y + area.height) * dy) + 1) - y,
  }
}

const numbers = (type: 'float64', channels: number, area: Area) => {
  const output = blankTile({ type, channels }, area)
  if (output.data instanceof Float64Array) return { output, data: output.data }
  throw invalidInput('Alignment needs numeric samples.')
}

/**
 * Draw `source` on the pixels of another image. A pixel that covers several pixels of the source
 * gets their mean, as when a picture is made smaller. Pixels outside the source have no value, or
 * the value at its edge with `edge`.
 */
function draw(tile: Tile, source: EngineImage, m: Matrix, area: Area, edge = false) {
  const { channels, stride, data } = tile
  const { output, data: out } = numbers('float64', channels, area)
  const { g = 0, h = 0 } = m
  const middle = point(m, area.x + area.width / 2, area.y + area.height / 2)
  const near = point(m, area.x + area.width / 2 + 1, area.y + area.height / 2)
  const below = point(m, area.x + area.width / 2, area.y + area.height / 2 + 1)
  const across = Math.max(1, Math.round(Math.hypot(near.x - middle.x, near.y - middle.y)))
  const down = Math.max(1, Math.round(Math.hypot(below.x - middle.x, below.y - middle.y)))
  const share = 1 / (across * down)
  const right = source.width - 1,
    bottom = source.height - 1
  for (let j = 0, k = 0; j < area.height; j++)
    for (let i = 0; i < area.width; i++, k += channels) {
      const x = area.x + i + 0.5,
        y = area.y + j + 0.5
      const z = 1 + g * x + h * y,
        u = (m.a * x + m.b * y + m.tx) / z,
        v = (m.c * x + m.d * y + m.ty) / z
      if (!edge && (u < 0 || v < 0 || u >= source.width || v >= source.height)) {
        for (let c = 0; c < channels; c++) out[k + c] = Number.NaN
        continue
      }
      for (let n = 0; n < down; n++)
        for (let l = 0; l < across; l++) {
          const px = x + (l + 0.5) / across - 0.5,
            py = y + (n + 0.5) / down - 0.5
          const w = 1 + g * px + h * py
          const sx = Math.max(0, Math.min(right, (m.a * px + m.b * py + m.tx) / w - 0.5)),
            sy = Math.max(0, Math.min(bottom, (m.c * px + m.d * py + m.ty) / w - 0.5))
          const ix = Math.floor(sx),
            iy = Math.floor(sy),
            dx = sx - ix,
            dy = sy - iy
          const next = dx ? channels : 0,
            under = dy ? stride : 0
          let p = (iy - tile.y) * stride + (ix - tile.x) * channels
          for (let c = 0; c < channels; c++, p++)
            out[k + c] =
              (out[k + c] ?? 0) +
              share *
                ((Number(data[p]) * (1 - dx) + Number(data[p + next]) * dx) * (1 - dy) +
                  (Number(data[p + under]) * (1 - dx) + Number(data[p + under + next]) * dx) * dy)
        }
    }
  return output
}

/** `source` on the pixels of `grid`. With `back`, the position leads from `source` to `grid`. */
function onto(
  context: Context,
  key: string,
  grid: EngineImage,
  source: EngineImage,
  fit: EngineValue<Alignment>,
  back = false,
): EngineImage {
  const matrix = (value: unknown) => {
    const { matrix } = given(value, Alignment).found
    return back ? inverse(matrix) : matrix
  }
  return ownImage(context, {
    key,
    inputs: [source],
    values: [fit],
    keep: true,
    kind: source.kind,
    type: 'float64',
    channels: source.channels,
    width: grid.width,
    height: grid.height,
    place: grid.place,
    needs: (area, _input, values) =>
      values ? box(matrix(values[0]), area, source, 1) : planned(area, grid, source),
    compute(area, [tile], [value]) {
      if (!tile) throw invalidInput('The second picture is missing.')
      return draw(tile, source, matrix(value), area, back)
    },
  })
}

/** The other picture on the pixels of this one. */
export const warped = (
  context: Context,
  key: string,
  a: Step,
  b: Step,
  fit: EngineValue<Alignment>,
): Step => ({ ...b, image: onto(context, key, a.image, b.image, fit) })

/** Below this size of the other picture, this one has detail that the other cannot hold. */
export const lessDetail = 0.95

/**
 * This picture without the detail that a smaller one cannot hold: made as small as the other one,
 * and drawn large again in the same way. It stays as it is when the other one is not smaller.
 */
export function softened(
  context: Context,
  key: string,
  a: Step,
  b: Step,
  fit: EngineValue<Alignment>,
): Step {
  const { image } = a
  // Doubles cannot hold all 64-bit integers.
  if (image.type === 'int64' || image.type === 'uint64') return a
  const small = onto(context, `${key}/small`, b.image, image, fit, true)
  const smaller = (value: unknown) => given(value, Alignment).found.scale < lessDetail
  const none = { x: 0, y: 0, width: 0, height: 0 }
  const soft = ownImage(context, {
    key,
    inputs: [image, small],
    values: [fit],
    keep: true,
    kind: image.kind,
    type: 'float64',
    channels: image.channels,
    width: image.width,
    height: image.height,
    place: image.place,
    needs(area, input, values) {
      if (!values) return input ? planned(area, image, small) : area
      const { matrix } = given(values[0], Alignment).found
      const used = smaller(values[0]) ? 1 : 0
      if (input !== used) return none
      return input ? box(matrix, area, small, 1) : area
    },
    compute(area, [large, little], [value]) {
      if (smaller(value)) {
        if (!little) throw invalidInput('The smaller picture is missing.')
        return draw(little, small, given(value, Alignment).found.matrix, area)
      }
      const { output, data } = numbers('float64', image.channels, area)
      if (!large) throw invalidInput('The picture is missing.')
      const wide = area.width * image.channels
      for (let y = 0, k = 0; y < area.height; y++)
        for (
          let x = 0,
            i = (area.y + y - large.y) * large.stride + (area.x - large.x) * image.channels;
          x < wide;
          x++
        )
          data[k++] = Number(large.data[i++])
      return output
    },
  })
  return { ...a, image: soft }
}

export function outside(m: Matrix, source: EngineImage, x: number, y: number) {
  const z = 1 + (m.g ?? 0) * (x + 0.5) + (m.h ?? 0) * (y + 0.5),
    u = (m.a * (x + 0.5) + m.b * (y + 0.5) + m.tx) / z,
    v = (m.c * (x + 0.5) + m.d * (y + 0.5) + m.ty) / z
  return u < 0 || v < 0 || u >= source.width || v >= source.height
}
