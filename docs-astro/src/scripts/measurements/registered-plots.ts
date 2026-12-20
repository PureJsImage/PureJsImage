import type { Landmark } from '../../../../src/analysis/registered/fit.ts'
import {
  type AffineMatrix,
  mapPoint,
  physicalAxes,
} from '../../../../src/analysis/registered/frame.ts'
import type { Plane, Point, Preview } from './registered-model.ts'

export type Side = 'image' | 'detector'
export type Mode = 'spectrum' | 'alignment' | 'patches'
export function concise(n: number) {
  return Number(Math.abs(n) < 0.001 ? n.toPrecision(6) : n.toFixed(4)).toString()
}
export function location(frame: Plane['frame'], p: Point) {
  const pixels = `(${concise(p.x)}, ${concise(p.y)}) px`
  if (p.x < 0 || p.y < 0 || p.x >= frame.width || p.y >= frame.height) return `${pixels} · outside`
  try {
    const axes = physicalAxes(frame)
    const { x, y } = mapPoint(axes, p)
    if (
      frame.axes[0].unit === 'm' &&
      frame.axes[1].unit === 'm' &&
      Math.max(Math.abs(axes[0]), Math.abs(axes[4])) < 1e-3
    )
      return `${pixels}\n${concise(x * 1e6)} µm, ${concise(y * 1e6)} µm`
    return `${pixels}\n${concise(x)} ${frame.axes[0].unit}, ${concise(y)} ${frame.axes[1].unit}`
  } catch {
    return `${pixels}\nCalibration unknown`
  }
}

function drawing(canvas: HTMLCanvasElement) {
  const { width: w, height: h } = canvas.getBoundingClientRect()
  // Bound the backing store even on a zoomed, high-density display.
  const dpr = Math.min(devicePixelRatio, 3, 2048 / Math.max(1, w, h))
  const width = Math.max(1, Math.round(w * dpr)),
    height = Math.max(1, Math.round(h * dpr))
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const c = canvas.getContext('2d')
  if (!c) throw new Error('Canvas unavailable')
  c.setTransform(width / Math.max(w, 1), 0, 0, height / Math.max(h, 1), 0, 0)
  c.clearRect(0, 0, w, h)
  c.imageSmoothingEnabled = false
  return { c, w, h }
}

function geometry(canvas: HTMLCanvasElement, plane: Plane) {
  const r = canvas.getBoundingClientRect()
  const scale = Math.min((r.width - 52) / plane.width, (r.height - 32) / plane.height)
  return {
    r,
    scale,
    x: (r.width - plane.width * scale) / 2,
    y: (r.height - plane.height * scale) / 2,
  }
}

export function position(canvas: HTMLCanvasElement, plane: Plane, event: PointerEvent) {
  const { r, x, y, scale } = geometry(canvas, plane)
  return {
    x: plane.x + Math.max(0, Math.min(plane.width, (event.clientX - r.left - x) / scale)),
    y: plane.y + Math.max(0, Math.min(plane.height, (event.clientY - r.top - y) / scale)),
  }
}

export function visiblePoint(plane: Plane, p: Point) {
  return (
    p.x >= plane.x &&
    p.x <= plane.x + plane.width &&
    p.y >= plane.y &&
    p.y <= plane.y + plane.height
  )
}

export function reveal(canvas: HTMLCanvasElement, plane: Plane, point: Point) {
  const viewport = canvas.parentElement
  if (!viewport) return
  const { x, y, scale } = geometry(canvas, plane)
  const px = x + (point.x - plane.x) * scale
  const py = y + (point.y - plane.y) * scale
  const { scrollLeft, scrollTop, clientWidth, clientHeight } = viewport
  if (px < scrollLeft + 8 || px > scrollLeft + clientWidth - 8)
    viewport.scrollLeft = px - clientWidth / 2
  if (py < scrollTop + 8 || py > scrollTop + clientHeight - 8)
    viewport.scrollTop = py - clientHeight / 2
}

function raster(
  data: ArrayLike<number>,
  w: number,
  h: number,
  channels = 1,
  channel = 0,
  heat = false,
) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  const img = ctx.createImageData(w, h)
  let min = Infinity,
    max = -Infinity
  for (let i = channel; i < data.length; i += channels) {
    const value = data[i]
    if (value === undefined || !Number.isFinite(value)) continue
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  for (let p = 0; p < w * h; p++) {
    const v = data[p * channels + channel] ?? Number.NaN
    const a = 4 * p
    const f = max === min ? 0.5 : (v - min) / (max - min)
    if (!Number.isFinite(v)) {
      img.data[a] = 240
      img.data[a + 1] = 40
      img.data[a + 2] = 142
    } else if (heat) {
      // Low to high counts progress from indigo through teal to pale yellow.
      img.data[a] = f < 0.68 ? 37 - 27 * f : 19 + 690 * (f - 0.68)
      img.data[a + 1] = 39 + 198 * Math.sqrt(f)
      img.data[a + 2] = 117 + 57 * Math.sin(f * Math.PI) - 52 * f
    } else {
      img.data[a] = 26 + 201 * f
      img.data[a + 1] = 39 + 199 * f
      img.data[a + 2] = 58 + 180 * f
    }
    img.data[a + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  return canvas
}
const images = new WeakMap<Plane, Map<number, HTMLCanvasElement>>()
function bitmap(plane: Plane, channel: number, heat: boolean) {
  const key = heat ? -1 : channel
  const planes = images.get(plane) ?? new Map<number, HTMLCanvasElement>()
  let output = planes.get(key)
  if (!output) {
    output = raster(plane.values, plane.width, plane.height, plane.channels, channel, heat)
    planes.set(key, output)
    images.set(plane, planes)
  }
  return output
}

export interface MapOptions {
  side: Side
  plane: Plane
  mode: Mode
  channel: number
  overlay: number
  patch: number
  show: string
  cursor?: Point
  other?: Plane
  result?: Preview
  landmarks: readonly Landmark[]
  polygon: readonly Point[]
}
function transform(c: CanvasRenderingContext2D, m: AffineMatrix) {
  c.transform(m[0], m[3], m[1], m[4], m[2], m[5])
}

export function drawMap(canvas: HTMLCanvasElement, options: MapOptions) {
  const { plane, mode, side, result, cursor, other, overlay, channel, landmarks, polygon } = options
  const { c, w, h } = drawing(canvas)
  const { scale, x, y } = geometry(canvas, plane)
  if (scale <= 0) return
  const { width, height } = plane
  const detector = side === 'detector'
  const m = result?.job.alignment
  c.save()
  c.translate(x, y)
  c.scale(scale, scale)
  c.drawImage(bitmap(plane, detector ? 0 : channel, detector), 0, 0)
  c.save()
  c.beginPath()
  c.rect(0, 0, width, height)
  c.clip()
  c.translate(-plane.x, -plane.y)
  if (detector && other && m && overlay) {
    c.save()
    c.globalAlpha = overlay
    transform(c, m.forward)
    c.drawImage(bitmap(other, channel, false), other.x, other.y)
    c.restore()
  }
  if (scale > 10) {
    c.lineWidth = 0.7 / scale
    c.strokeStyle = 'rgba(220,242,255,.23)'
    c.beginPath()
    for (let i = 1; i < width; i++) {
      c.moveTo(plane.x + i, plane.y)
      c.lineTo(plane.x + i, plane.y + height)
    }
    for (let i = 1; i < height; i++) {
      c.moveTo(plane.x, plane.y + i)
      c.lineTo(plane.x + width, plane.y + i)
    }
    c.stroke()
  }
  if (detector && result) {
    const b = result.job.region.bounds
    c.strokeStyle = '#0a1226'
    c.lineWidth = Math.min(0.08, 2 / scale)
    c.fillStyle = '#fff'
    const r = Math.min(0.31, Math.max(0.085, 5 / scale))
    for (let j = Math.max(0, plane.y - b.y); j < Math.min(b.height, plane.y + height - b.y); j++)
      for (let i = Math.max(0, plane.x - b.x); i < Math.min(b.width, plane.x + width - b.x); i++) {
        if (!result.arrays.mask[j * b.width + i]) continue
        c.beginPath()
        c.arc(b.x + i + 0.5, b.y + j + 0.5, r, 0, 2 * Math.PI)
        c.fill()
        c.stroke()
      }
  }
  if (!detector && mode === 'patches' && result) patchGrid(c, scale, options, result)
  function path(points: readonly Point[], color: string, closed = true) {
    if (!points.length) return
    c.beginPath()
    for (const p of points) c.lineTo(p.x, p.y)
    if (closed) c.closePath()
    c.strokeStyle = '#0b1634'
    c.lineWidth = 4 / scale
    c.stroke()
    c.strokeStyle = color
    c.lineWidth = 2 / scale
    c.stroke()
  }
  if (m && mode === 'alignment') {
    c.setLineDash([5 / scale, 4 / scale])
    path(detector ? m.footprint : m.footprint.map((p) => mapPoint(m.inverse, p)), '#f5da73')
    c.setLineDash([])
  }
  if (mode !== 'patches' || detector)
    path(detector ? (result?.job.region.vertices ?? []) : polygon, '#5bffdb')
  if (cursor) {
    c.lineWidth = 1.8 / scale
    c.strokeStyle = '#111d37'
    c.beginPath()
    c.moveTo(cursor.x, plane.y)
    c.lineTo(cursor.x, plane.y + height)
    c.moveTo(plane.x, cursor.y)
    c.lineTo(plane.x + width, cursor.y)
    c.stroke()
    c.strokeStyle = '#ff92aa'
    c.lineWidth = 1.3 / scale
    c.stroke()
  }
  c.restore()
  c.restore()
  if (mode === 'alignment') {
    c.font = 'bold 11px system-ui'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    for (const [i, pair] of landmarks.entries()) {
      if (pair.role === 'disabled') continue
      const p = detector ? pair.to : pair.from
      if (!visiblePoint(plane, p)) continue
      const u = x + (p.x - plane.x) * scale,
        v = y + (p.y - plane.y) * scale
      c.fillStyle = pair.role === 'checkpoint' ? '#ffe398' : '#f1f8ff'
      c.strokeStyle = '#12203b'
      c.lineWidth = 1.5
      c.beginPath()
      if (pair.role === 'checkpoint') c.rect(u - 9, v - 9, 18, 18)
      else c.arc(u, v, 9, 0, 2 * Math.PI)
      c.fill()
      c.stroke()
      c.fillStyle = '#12203b'
      c.fillText(String(i + 1), u, v + 0.5)
    }
  } else if (!detector && mode === 'spectrum') {
    for (const p of polygon) {
      if (!visiblePoint(plane, p)) continue
      c.fillStyle = '#5bffdb'
      c.strokeStyle = '#0b1634'
      c.lineWidth = 1.5
      c.beginPath()
      c.arc(x + (p.x - plane.x) * scale, y + (p.y - plane.y) * scale, 4, 0, Math.PI * 2)
      c.fill()
      c.stroke()
    }
  }
  if (mode !== 'alignment') {
    c.font = '11px monospace'
    c.fillStyle = '#c0cde0'
    c.textAlign = 'right'
    c.textBaseline = 'middle'
    c.fillText(String(plane.x + width), w - x, Math.min(h - 6, y + height * scale + 9))
    c.fillText(String(plane.y + height), x - 4, y + height * scale - 4, x - 6)
    c.fillText(String(plane.y), x - 4, y + 5, x - 6)
    c.textAlign = 'left'
    c.fillText(String(plane.x), x, Math.min(h - 6, y + height * scale + 9))
  }
}

function patchGrid(
  c: CanvasRenderingContext2D,
  scale: number,
  options: MapOptions,
  result: Preview,
) {
  const grid = result.job.patches,
    settings = result.job.request.patches
  if (!grid || !settings) return
  c.save()
  transform(c, grid.gridToBase)
  const data = result.arrays.stitch
  if (data && options.show !== 'grid') {
    const n = grid.width * grid.height
    const mask = document.createElement('canvas')
    mask.width = grid.width
    mask.height = grid.height
    const ctx = mask.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')
    const pixels = ctx.createImageData(mask.width, mask.height)
    const { plane, channel } = options
    for (let i = 0; i < n; i++) {
      const weight = data[i + n]
      if (!weight) continue
      const value = data[i] ?? 0
      const expected = plane.values[i * plane.channels + channel]
      const direct =
        settings.threshold === undefined ? expected : Number((expected ?? 0) >= settings.threshold)
      const error = options.show === 'error'
      const lit = error ? value !== direct : value > 0
      const k = 4 * i
      pixels.data[k] = lit ? (error ? 255 : 57) : 18
      pixels.data[k + 1] = lit ? (error ? 77 : 225) : 34
      pixels.data[k + 2] = lit ? (error ? 105 : 178) : 60
      pixels.data[k + 3] = error
        ? 205
        : settings.threshold === undefined
          ? Math.min(200, value)
          : 158
    }
    ctx.putImageData(pixels, 0, 0)
    c.save()
    if (settings.extent) {
      // The final sampled cell can straddle the edge of the selected area.
      c.beginPath()
      c.rect(
        0,
        0,
        settings.extent.width / grid.gridToBase[0],
        settings.extent.height / grid.gridToBase[4],
      )
      c.clip()
    }
    c.drawImage(mask, 0, 0)
    c.restore()
  }
  c.lineWidth = 0.9 / (scale * grid.gridToBase[0])
  c.strokeStyle = '#c9d2ee'
  for (const p of grid.geometry) {
    c.strokeRect(p.x + p.core.x, p.y + p.core.y, p.core.width, p.core.height)
  }
  const p = grid.geometry[options.patch]
  if (p) {
    c.lineWidth *= 2
    c.strokeStyle = '#ffe398'
    c.strokeRect(p.x, p.y, settings.size[0], settings.size[1])
    c.strokeStyle = '#64ffe2'
    c.strokeRect(p.x + p.core.x, p.y + p.core.y, p.core.width, p.core.height)
  }
  c.restore()
}

export function drawPatch(
  canvas: HTMLCanvasElement,
  data: Float64Array,
  width: number,
  height: number,
  validity: boolean,
) {
  const { c, w, h } = drawing(canvas)
  const s = Math.min(w / width, h / height)
  const x = (w - s * width) / 2,
    y = (h - s * height) / 2
  if (validity) {
    for (let i = 0; i < data.length; i++) {
      c.fillStyle = data[i] ? '#64e8b3' : '#27334c'
      c.fillRect(x + (i % width) * s, y + Math.floor(i / width) * s, s, s)
    }
  } else c.drawImage(raster(data, width, height), x, y, s * width, s * height)
}

export function drawSpectrum(
  canvas: HTMLCanvasElement,
  values: Float64Array,
  unit: string,
  at: (i: number) => number,
  preview?: Preview,
) {
  const { c, w, h } = drawing(canvas)
  const style = getComputedStyle(canvas)
  const margin = 46,
    base = h - 30,
    width = w - margin - 12,
    height = h - 54
  if (width < 10 || height < 10) return
  let peak = 0
  for (const n of values) peak = Math.max(peak, n)
  const n = values.length
  const x = (i: number) => margin + (width * (i + 0.5)) / n
  const y = (v: number) => base - (v * height) / Math.max(peak, 1)
  const brand = style.getPropertyValue('--brand-strong')
  c.font = '12px system-ui'
  c.textAlign = 'right'
  c.textBaseline = 'middle'
  for (const f of [0, 0.5, 1]) {
    const v = peak * f
    c.fillStyle = style.color
    c.fillText(v < 1e4 ? concise(v) : v.toExponential(1), margin - 6, y(v))
    c.fillStyle = style.getPropertyValue('--line-strong')
    c.fillRect(margin, y(v), width, 1)
  }
  for (const [i, window] of (preview?.job.windows ?? []).entries()) {
    const a = window.indices[0] ?? 0,
      b = window.indices.at(-1) ?? 0
    c.fillStyle = style.getPropertyValue(i === 0 ? '--brand' : '--mint')
    c.globalAlpha = 0.13
    c.fillRect(x(a - 0.5), base - height, Math.max(1, x(b + 0.5) - x(a - 0.5)), height)
    c.globalAlpha = 1
  }
  c.textAlign = 'center'
  if (n <= 16) {
    for (let i = 0; i < n; i++) {
      const value = values[i] ?? 0
      const bw = Math.min((width / n) * 0.48, 64)
      c.fillStyle = style.getPropertyValue(i % 2 ? '--mint' : '--brand-strong')
      c.fillRect(x(i) - bw / 2, y(value), bw, base - y(value))
      c.fillStyle = style.color
      if (n < 6) c.fillText(String(value), x(i), y(value) - 10)
    }
  } else {
    c.beginPath()
    for (let i = 0; i < n; i++) c.lineTo(x(i), y(values[i] ?? 0))
    c.strokeStyle = brand
    c.lineWidth = 1.5
    c.stroke()
  }
  c.fillStyle = style.color
  const ticks = n <= 4 ? n : Math.min(5, Math.floor(width / 80) + 1)
  for (let i = 0; i < ticks; i++) {
    const k = Math.round(((n - 1) * i) / Math.max(1, ticks - 1))
    c.textAlign = n <= 4 ? 'center' : i === 0 ? 'left' : i === ticks - 1 ? 'right' : 'center'
    c.fillText(`${concise(at(k))} ${unit}`, x(k), h - 12)
  }
}
