import { blankTile } from '../../engine/tile.ts'
import type { Area, EngineImage, EngineValue } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { normalize } from '../../locate/features.ts'
import { type Location, match, type Picture } from '../../locate/match.ts'
import { type Context, colors, derived, given, ownImage, ownValue, type Step } from '../step.ts'

import { Plain, sameShape, straight } from './plain.ts'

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
  constructor(found: Location) {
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
      if (found.answer !== 'yes')
        throw invalidInput(
          `Cannot align these images (${found.answer}). ${found.reason} Choose matching regions or omit align.`,
        )
      return new Alignment(found)
    },
  )
}

export function mapped(fit: Location, area: Area, image: EngineImage, border = 0): Area {
  const { x, y, width, height } = area
  const p = [
    fit.toWhole(x, y),
    fit.toWhole(x + width, y),
    fit.toWhole(x, y + height),
    fit.toWhole(x + width, y + height),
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

/** Read the bounding rectangle of each transformed tile. */
export function warped(
  context: Context,
  key: string,
  a: Step,
  b: Step,
  fit: EngineValue<Alignment>,
): Step {
  const source = b.image
  const image = ownImage(context, {
    key,
    inputs: [source],
    values: [fit],
    keep: true,
    kind: source.kind,
    type: 'float64',
    channels: source.channels,
    width: a.image.width,
    height: a.image.height,
    place: a.image.place,
    needs(area, _input, values) {
      if (values) return mapped(given(values[0], Alignment).found, area, source, 1)
      // Plan a scaled copy in place. Otherwise every tile appears to need only
      // the first rows, so the cache drops later rows of a forward decoder too soon.
      if (sameShape(a.image, source)) {
        const dx = source.width / a.image.width,
          dy = source.height / a.image.height
        const x = Math.max(0, Math.floor(area.x * dx) - 1),
          y = Math.max(0, Math.floor(area.y * dy) - 1)
        return {
          x,
          y,
          width: Math.min(source.width, Math.ceil((area.x + area.width) * dx) + 1) - x,
          height: Math.min(source.height, Math.ceil((area.y + area.height) * dy) + 1) - y,
        }
      }
      return {
        x: 0,
        y: 0,
        width: Math.min(source.width, area.width + 2),
        height: Math.min(source.height, area.height + 2),
      }
    },
    compute(area, [tile], [value]) {
      const { matrix: m } = given(value, Alignment).found
      if (!tile) throw invalidInput('The second picture is missing.')
      const output = blankTile({ type: 'float64', channels: source.channels }, area)
      if (!(output.data instanceof Float64Array))
        throw invalidInput('Alignment needs numeric samples.')
      const { channels, stride, data } = tile
      for (let j = 0, k = 0; j < area.height; j++)
        for (let i = 0; i < area.width; i++) {
          const x = area.x + i + 0.5,
            y = area.y + j + 0.5
          const z = 1 + (m.g ?? 0) * x + (m.h ?? 0) * y,
            u = (m.a * x + m.b * y + m.tx) / z,
            v = (m.c * x + m.d * y + m.ty) / z
          if (u < 0 || v < 0 || u >= source.width || v >= source.height) {
            for (let c = 0; c < channels; c++) output.data[k++] = Number.NaN
            continue
          }
          const sx = Math.max(0, Math.min(source.width - 1, u - 0.5)),
            sy = Math.max(0, Math.min(source.height - 1, v - 0.5))
          const ix = Math.floor(sx),
            iy = Math.floor(sy),
            dx = sx - ix,
            dy = sy - iy
          const right = dx && ix + 1 < source.width ? channels : 0,
            below = dy && iy + 1 < source.height ? stride : 0
          let p = (iy - tile.y) * stride + (ix - tile.x) * channels
          for (let c = 0; c < channels; c++, p++) {
            output.data[k++] =
              (Number(data[p]) * (1 - dx) + Number(data[p + right]) * dx) * (1 - dy) +
              (Number(data[p + below]) * (1 - dx) + Number(data[p + below + right]) * dx) * dy
          }
        }
      return output
    },
  })
  return { ...b, image }
}
export function outside(
  m: import('../../locate/fit.ts').Matrix,
  source: EngineImage,
  x: number,
  y: number,
) {
  const z = 1 + (m.g ?? 0) * (x + 0.5) + (m.h ?? 0) * (y + 0.5),
    u = (m.a * (x + 0.5) + m.b * (y + 0.5) + m.tx) / z,
    v = (m.c * (x + 0.5) + m.d * (y + 0.5) + m.ty) / z
  return u < 0 || v < 0 || u >= source.width || v >= source.height
}
