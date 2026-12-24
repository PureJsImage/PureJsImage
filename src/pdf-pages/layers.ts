import type { Area } from '../readers/pdf/pixels.ts'
import { bound } from '../readers/pdf/syntax.ts'
import { blend } from './blend.ts'
import { pictureRows } from './sampler.ts'
import { clipBand, extent, type Group, intersect, type Mark, type Scanner } from './scan.ts'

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
  if (!a && !f) return
  const i = p * 3
  if (a === 1 && f === 1 && !mode) {
    s.rgb[i] = rgb >> 16
    s.rgb[i + 1] = rgb >> 8
    s.rgb[i + 2] = rgb
    if (s.shape && s.alpha) s.shape[p] = s.alpha[p] = 255
    return
  }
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
  const { rgb: dst, alpha, shape } = s
  const old = (alpha ? Number(alpha[p]) : 255) * (1 - (s.knockout ? f : a))
  const total = old + 255 * a
  if (shape && alpha) {
    shape[p] = Math.round(255 * f + Number(shape[p]) * (1 - f))
    alpha[p] = Math.round(total)
  }
  if (!total) return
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
  // Only a blend mode reads the colors behind a group. Without one the group does not need a copy.
  const alone = isolated || !marks.some((m) => m.blend || (m.group && !m.group.isolated))
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const m of marks) {
    let part = intersect(extent(m.clip), m.shape)
    if (m.group?.extent) part = intersect(part, m.group.extent)
    box.left = Math.min(box.left, part.left)
    box.top = Math.min(box.top, part.top)
    box.right = Math.max(box.right, part.right)
    box.bottom = Math.max(box.bottom, part.bottom)
  }
  return {
    marks,
    isolated: alone,
    knockout,
    scratch: (alone ? 5 : 9) + scratch(marks),
    ...(marks.length && { extent: box }),
  }
}

const parts = Float64Array.from({ length: 256 }, (_, i) => i / 255)
/** Steps for one drawn pixel. A blend mode costs several times as much as a plain color. */
const drawn = (blend: number) => (blend ? 10 : 2)
/** Put a finished group onto its parent, and return the number of pixels that changed. */
function paste(
  { rgb, alpha, shape }: Target,
  box: Area,
  dst: Surface,
  mask: Uint8Array,
  clip: Uint8Array | undefined,
  opacity: number,
  blend: number,
) {
  const { area } = dst
  let count = 0
  for (let y = 0, k = 0; y < box.height; y++) {
    let p = (box.y + y - area.y) * area.width + box.x - area.x
    for (let x = 0; x < box.width; x++, k++, p++) {
      if (!mask[k] || (!shape[k] && !alpha[k])) continue
      count++
      let f = Number(parts[Number(mask[k])])
      if (clip) f *= Number(parts[Number(clip[k])])
      const a = f * opacity * Number(parts[Number(alpha[k])])
      f *= Number(parts[Number(shape[k])])
      const color =
        (Number(rgb[3 * k]) << 16) | (Number(rgb[3 * k + 1]) << 8) | Number(rgb[3 * k + 2])
      put(dst, p, color, a, f, blend)
    }
  }
  return count
}

/** Draw a color or a picture that has no soft mask, and return the number of pixels. */
function stamp(
  m: Mark,
  box: Area,
  dst: Surface,
  mask: Uint8Array,
  clip: Uint8Array | undefined,
  spans: Scanner | undefined,
  rows: ((y: number, k: number) => Int32Array) | undefined,
) {
  const { area } = dst
  const { color, opacity, blend = 0, picture } = m
  // Outside of a stencil or a gradient there is no shape either.
  const solid = !m.ais && !picture?.stencil && !m.group
  let count = 0
  for (let y = 0; y < box.height; y++) {
    const start = spans ? Number(spans.from[y]) : 0,
      end = spans ? Number(spans.to[y]) : box.width
    if (start >= end) continue
    const line = rows?.(box.y + y, y * box.width)
    let k = y * box.width + start
    let p = (box.y + y - area.y) * area.width + box.x - area.x + start
    for (let x = start; x < end; x++, k++, p++) {
      if (!mask[k]) continue
      count++
      let f = Number(parts[Number(mask[k])])
      if (clip) f *= Number(parts[Number(clip[k])])
      let a = f * opacity
      if (m.ais) f *= opacity
      let rgb = color
      if (line) {
        rgb = Number(line[x])
        const cover = Number(parts[rgb >>> 24])
        a *= cover
        if (!solid) f *= cover
      }
      put(dst, p, rgb, a, f, blend)
    }
  }
  return count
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
    const { soft, group, picture, opacity, ais, blend = 0 } = m
    if (group && !group.paint && !group.marks.length) return
    // Outside of the marks of a group nothing changes.
    let box = scanner.bounds(m.shape, area)
    if (box && m.clip) box = scanner.bounds(extent(m.clip), box)
    if (box && group?.extent) box = scanner.bounds(group.extent, box)
    if (!box) return
    if (group?.rows && !soft && !ais && !picture) {
      const n = box.width * box.height
      scanner.spend(n / 4)
      const clipped = m.clip && clipBand(scanner, m.clip, box, mask, clip)
      scanner.scan(m.shape, box, mask)
      if (clipped) for (let k = 0; k < n; k++) if (!clip[k]) mask[k] = 0
      const rows = group.rows(scanner, box, mask, space)
      const count = stamp(m, box, dst, mask, clipped ? clip : undefined, undefined, rows)
      scanner.spend(count * drawn(blend))
      return
    }
    let sm: Surface | undefined
    if (soft?.group.extent) {
      const part = scanner.bounds(intersect(soft.shape, soft.group.extent), box)
      if (part) {
        sm = this.layer(soft.group, part, space, undefined, soft.background)
        space = space.subarray(part.width * part.height * soft.group.scratch)
      }
    }
    const src = group ? this.layer(group, box, space, dst, undefined, m.shape) : undefined
    const clipped = m.clip && clipBand(scanner, m.clip, box, mask, clip)
    scanner.scan(m.shape, box, mask)
    if (src && !soft && !ais && !picture) {
      const count = paste(src, box, dst, mask, clipped ? clip : undefined, opacity, blend)
      scanner.spend(count * drawn(blend))
      return
    }
    const rows = picture && pictureRows(picture, box.x, box.width, m.color)
    if (!src && !soft) {
      const count = stamp(m, box, dst, mask, clipped ? clip : undefined, scanner, rows)
      scanner.spend(count * drawn(blend))
      return
    }
    const bg = soft?.background ?? 0,
      dark = 0.3 * (bg >> 16) + 0.59 * ((bg >> 8) & 255) + 0.11 * (bg & 255)
    const at = sm?.area
    scanner.spend(box.width * box.height * drawn(blend))
    for (let y = box.y, k = 0; y < box.y + box.height; y++) {
      const line = rows?.(y)
      let p = (y - area.y) * area.width + box.x - area.x
      for (let x = box.x; x < box.x + box.width; x++, k++, p++) {
        if (!mask[k]) continue
        let f = Number(mask[k]) / 255
        if (clipped) f *= Number(clip[k]) / 255
        if (!f) continue
        let factor = opacity
        if (soft) {
          let value = 0
          if (sm && at && x >= at.x && x < at.x + at.width && y >= at.y && y < at.y + at.height) {
            const j = (y - at.y) * at.width + x - at.x
            value = sm.alpha?.[j] ?? 0
            if (soft.background !== undefined)
              value = Math.round(
                dark +
                  (value / 255) *
                    (0.3 * Number(sm.rgb[3 * j]) +
                      0.59 * Number(sm.rgb[3 * j + 1]) +
                      0.11 * Number(sm.rgb[3 * j + 2]) -
                      dark),
              )
          } else if (soft.background !== undefined) value = Math.round(dark)
          factor *= (soft.transfer?.[value] ?? value) / 255
        }
        let rgb = m.color,
          a = f * factor
        if (ais) f *= factor
        if (src) {
          a *= Number(src.alpha[k]) / 255
          f *= Number(src.shape[k]) / 255
          rgb =
            (Number(src.rgb[3 * k]) << 16) |
            (Number(src.rgb[3 * k + 1]) << 8) |
            Number(src.rgb[3 * k + 2])
          if (line && picture?.stencil) {
            const stencil = (Number(line[x - box.x]) >>> 24) / 255
            a *= stencil
            f *= stencil
          }
        } else if (line) {
          rgb = Number(line[x - box.x])
          const cover = (rgb >>> 24) / 255
          a *= cover
          if (picture?.stencil || ais) f *= cover
        }
        put(dst, p, rgb, a, f, blend)
      }
    }
  }
}
