import type { Area } from '../readers/pdf/pixels.ts'
import { bound } from '../readers/pdf/syntax.ts'
import { blend } from './blend.ts'
import { sample } from './pictures.ts'
import { clipBand, type Group, type Mark, type Scanner } from './scan.ts'

// Store the contribution of the group separately from its initial backdrop.
// A non-isolated group uses that backdrop for blending, even in a nested group.
// Only the contribution is painted back onto the parent.
interface Surface {
  area: Area
  rgb: Uint8Array
  alpha?: Uint8Array
  shape?: Uint8Array
  back?: Uint8Array
  knockout?: boolean
}
function backdrop(s: Surface, p: number) {
  const i = p * 3,
    j = p * 4
  const a = s.knockout ? 0 : (s.alpha?.[p] ?? 255)
  const r = Number(s.rgb[i]),
    g = Number(s.rgb[i + 1]),
    b = Number(s.rgb[i + 2])
  const back = s.back
  if (a === 255 || !back) return (a << 24) | (r << 16) | (g << 8) | b
  const w = Number(back[j + 3]) * (1 - a / 255),
    total = a + w
  if (!total) return 0
  return (
    (Math.round(total) << 24) |
    (Math.round((r * a + Number(back[j]) * w) / total) << 16) |
    (Math.round((g * a + Number(back[j + 1]) * w) / total) << 8) |
    Math.round((b * a + Number(back[j + 2]) * w) / total)
  )
}

export function put(s: Surface, p: number, rgb: number, a: number, f: number, mode: number) {
  const i = p * 3
  let r = (rgb >> 16) & 255,
    g = (rgb >> 8) & 255,
    b = rgb & 255
  if (mode) {
    const base = backdrop(s, p)
    const mix = blend(mode, (base >> 16) & 255, (base >> 8) & 255, base & 255, rgb)
    const weight = (base >>> 24) / 255
    r += weight * (((mix >> 16) & 255) - r)
    g += weight * (((mix >> 8) & 255) - g)
    b += weight * ((mix & 255) - b)
  }
  const old = (s.alpha?.[p] ?? 255) * (1 - (s.knockout ? f : a))
  const total = old + 255 * a
  if (s.shape && s.alpha) {
    s.shape[p] = Math.round(255 * f + Number(s.shape[p]) * (1 - f))
    s.alpha[p] = Math.round(total)
  }
  if (!total) return
  const dst = s.rgb
  dst[i] = Math.round((Number(dst[i]) * old + r * 255 * a) / total)
  dst[i + 1] = Math.round((Number(dst[i + 1]) * old + g * 255 * a) / total)
  dst[i + 2] = Math.round((Number(dst[i + 2]) * old + b * 255 * a) / total)
}

export interface Target extends Surface {
  alpha: Uint8Array
  shape: Uint8Array
}
export type Paint = (
  painter: Painter,
  target: Target,
  space: Uint8Array,
  shape?: Mark['shape'],
) => void

export function scratch(marks: Mark[]) {
  let bytes = 0
  for (const m of marks) {
    const sm = m.soft?.group.scratch ?? 0
    bytes = Math.max(bytes, sm + (m.group?.scratch ?? 0))
  }
  return bytes
}
export function group(marks: Mark[], isolated: boolean, knockout: boolean): Group {
  return { marks, isolated, knockout, scratch: (isolated ? 5 : 9) + scratch(marks) }
}

export class Painter {
  scanner: Scanner
  mask: Uint8Array
  clip: Uint8Array
  constructor(scanner: Scanner, mask: Uint8Array, clip: Uint8Array) {
    this.scanner = scanner
    this.mask = mask
    this.clip = clip
  }
  layer(
    group: Group,
    area: Area,
    space: Uint8Array,
    parent?: Surface,
    background?: number,
    bounds?: Mark['shape'],
  ) {
    const n = area.width * area.height
    const { isolated, knockout } = group
    this.scanner.spend(n)
    bound(space.length >= n * group.scratch)
    const rgb = space.subarray(0, n * 3),
      alpha = space.subarray(n * 3, n * 4),
      shape = space.subarray(n * 4, n * 5)
    space.fill(0, 0, n * 5)
    const result: Target = { area, rgb, alpha, shape, knockout }
    if (!isolated) {
      const back = space.subarray(n * 5, n * 9)
      result.back = back
      for (let y = 0, j = 0; y < area.height; y++) {
        let p = parent
          ? (area.y + y - parent.area.y) * parent.area.width + area.x - parent.area.x
          : 0
        for (let x = 0; x < area.width; x++, p++, j += 4) {
          const c = parent
            ? backdrop(parent, p)
            : background === undefined
              ? 0
              : background | 0xff000000
          back[j] = c >> 16
          back[j + 1] = c >> 8
          back[j + 2] = c
          back[j + 3] = c >>> 24
        }
      }
    }
    const rest = space.subarray(n * (isolated ? 5 : 9))
    group.paint?.(this, result, rest, bounds)
    this.scanner.spend(group.marks.length)
    for (const m of group.marks) this.draw(m, result, rest)
    return result
  }
  draw(m: Mark, dst: Surface, space: Uint8Array) {
    const { area } = dst
    const { scanner, mask, clip } = this
    let box = scanner.bounds(m.shape, area)
    if (!box) return
    for (let c = m.clip; c; c = c.parent) {
      scanner.spend(1)
      box = scanner.bounds(c.shape, box)
      if (!box) return
    }
    const { soft, group, picture } = m
    let sm: Surface | undefined
    if (soft) {
      const part = scanner.bounds(soft.shape, box)
      if (part) {
        sm = this.layer(soft.group, part, space, undefined, soft.background)
        space = space.subarray(part.width * part.height * soft.group.scratch)
      }
    }
    const src = group ? this.layer(group, box, space, dst, undefined, m.shape) : undefined
    if (m.clip) clipBand(scanner, m.clip, box, mask, clip)
    scanner.scan(m.shape, box, mask)
    for (let y = box.y, k = 0; y < box.y + box.height; y++) {
      let p = (y - area.y) * area.width + box.x - area.x
      for (let x = box.x; x < box.x + box.width; x++, k++, p++) {
        let f = Number(mask[k]) / 255
        if (m.clip) f *= Number(clip[k]) / 255
        if (!f) continue
        let factor = m.opacity
        if (soft) {
          const a = sm?.area
          const j =
            a && x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height
              ? (y - a.y) * a.width + x - a.x
              : -1
          const alpha = j < 0 ? 0 : (sm?.alpha?.[j] ?? 0)
          let value = alpha
          if (soft.background !== undefined) {
            const bg = soft.background
            const lum = 0.3 * (bg >> 16) + 0.59 * ((bg >> 8) & 255) + 0.11 * (bg & 255)
            value = Math.round(
              lum +
                (alpha / 255) *
                  (0.3 * (sm?.rgb[3 * j] ?? 0) +
                    0.59 * (sm?.rgb[3 * j + 1] ?? 0) +
                    0.11 * (sm?.rgb[3 * j + 2] ?? 0) -
                    lum),
            )
          }
          factor *= (soft.transfer?.[value] ?? value) / 255
        }
        let rgb = m.color,
          a = f * factor
        if (m.ais) f *= factor
        if (src) {
          a *= (src.alpha?.[k] ?? 0) / 255
          f *= (src.shape?.[k] ?? 0) / 255
          rgb =
            (Number(src.rgb[3 * k]) << 16) |
            (Number(src.rgb[3 * k + 1]) << 8) |
            Number(src.rgb[3 * k + 2])
          if (picture?.stencil) {
            const stencil = (sample(picture, x + 0.5, y + 0.5, 0) >>> 24) / 255
            a *= stencil
            f *= stencil
          }
        } else if (picture) {
          rgb = sample(picture, x + 0.5, y + 0.5, rgb)
          const opacity = (rgb >>> 24) / 255
          a *= opacity
          if (picture.stencil || m.ais) f *= opacity
        }
        if (a || dst.shape) put(dst, p, rgb, a, f, m.blend ?? 0)
      }
    }
  }
}
