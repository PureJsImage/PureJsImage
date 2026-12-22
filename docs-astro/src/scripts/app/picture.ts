// The picture in the middle: move, zoom, tiles, and marks that belong to positions in the file.

import { type Pixel, same } from './program.ts'
import type { Area, Picture, Placed, Tiles } from './protocol.ts'

export interface Mark extends Area {
  readonly label?: string
}

export interface Viewer {
  /** Show a picture. The place on the screen stays when it covers the same file. */
  show(picture: Picture | undefined): void
  /** Sharper tiles over the picture. */
  tiles(tiles: Tiles | undefined): void
  /** Show the whole picture, and forget where the person was. */
  showAll(): void
  zoom(factor: number, at?: Pixel): void
  actualSize(): void
  mark(marks: readonly Mark[]): void
  points(points: readonly Pixel[]): void
  /** Bring a place into view without changing the zoom more than needed. */
  goTo(area: Area): void
  /** Let the person draw a rectangle. It gives nothing when they press Escape. */
  draw(): Promise<Area | undefined>
  /** The part of the file on the screen. */
  visible(): Area | undefined
  /** The screen shows each pixel of the picture larger than it is. */
  coarse(): boolean
  /** True when every pixel on the screen comes from the full computation. */
  exact(): boolean
  /** Screen pixels for each pixel of the file. */
  scale(): number
  redraw(): void
}

/** The place of a picture on the screen: as wide and as high as it is drawn. */
const spreadOf = ({ area, swapped }: Placed): Area =>
  swapped ? { ...area, width: area.height, height: area.width } : area

/** A rectangle of the file, where the picture shows it. */
export function shownAt(placed: Placed, { x, y, width, height }: Area): Area {
  const { area, flipX, flipY, swapped } = placed
  const whole = spreadOf(placed)
  const [across, down] = [x - area.x, y - area.y]
  const [a, b, wide, high] = swapped ? [down, across, height, width] : [across, down, width, height]
  return {
    x: area.x + (flipX ? whole.width - a - wide : a),
    y: area.y + (flipY ? whole.height - b - high : b),
    width: wide,
    height: high,
  }
}

/** A rectangle of the picture, as a rectangle of the file. */
export function storedAt(placed: Placed, { x, y, width, height }: Area): Area {
  const { area, flipX, flipY, swapped } = placed
  const whole = spreadOf(placed)
  const a = flipX ? whole.width - (x - area.x) - width : x - area.x
  const b = flipY ? whole.height - (y - area.y) - height : y - area.y
  return swapped
    ? { x: area.x + b, y: area.y + a, width: height, height: width }
    : { x: area.x + a, y: area.y + b, width, height }
}

interface Held {
  bitmap?: ImageBitmap
  readonly stop: AbortController
  used: number
}

export interface ViewerEvents {
  tile(level: number, x: number, y: number, signal: AbortSignal): Promise<ImageBitmap>
  /** `share` is the same place in the picture, from 0 to 1. */
  hover(at: Pixel | undefined, share?: Pixel): void
  click(at: Pixel): void
  /** The person moved, or tiles have arrived. */
  changed(): void
}

const mostTiles = 256
const largestZoom = 64

export function createViewer(canvas: HTMLCanvasElement, events: ViewerEvents): Viewer {
  const context = canvas.getContext('2d')
  let picture: Picture | undefined
  let tiles: Tiles | undefined
  let marks: readonly Mark[] = []
  let points: readonly Pixel[] = []
  const held = new Map<string, Held>()
  /** Screen pixels for each pixel of the file, and the place at the top left. */
  let scale = 1
  let left = 0
  let top = 0
  let ratio = 1
  let fitted = true
  let waiting = false
  let frame = 0
  let drawing: { from?: Pixel; to?: Pixel; done(area: Area | undefined): void } | undefined

  /** What the picture takes on the screen, in pixels of the file. */
  const spread = () => picture && spreadOf(picture)

  const fitScale = ({ width, height }: Area) =>
    Math.min(canvas.width / width, canvas.height / height)

  function showAll() {
    fitted = true
    const area = spread()
    if (!area || !canvas.width) return
    scale = Math.min(fitScale(area), 8 * ratio)
    left = area.x + (area.width - canvas.width / scale) / 2
    top = area.y + (area.height - canvas.height / scale) / 2
    redraw()
  }

  /** Keep some of the picture on the screen. */
  function hold() {
    const area = spread()
    if (!area) return
    const [across, down] = [canvas.width / scale, canvas.height / scale]
    const keep = (at: number, start: number, length: number, room: number) =>
      Math.min(
        start + length - Math.min(length, room) / 4,
        Math.max(start - room + Math.min(length, room) / 4, at),
      )
    left = keep(left, area.x, area.width, across)
    top = keep(top, area.y, area.height, down)
  }

  const toPlace = ({ x, y }: Pixel): Pixel => ({ x: left + x / scale, y: top + y / scale })

  /** The level whose pixels are about as large as those of the screen. An exact one wins. */
  function levelFor() {
    if (!tiles || !picture) return undefined
    const { levels } = tiles
    const area = spreadOf(picture)
    const sharper = (level: number) => {
      const { width = 1 } = levels[level] ?? {}
      return (area.width / width) * scale
    }
    // The picture itself is sharp enough.
    if (picture.scale * scale <= 1.1 * (picture.exact ? 1 : 0.5)) return undefined
    let best = 0
    while (best + 1 < levels.length && sharper(best + 1) <= 1.1) best++
    while (best > 0 && !levels[best]?.exact && countOf(best - 1) <= 96) best--
    return best
  }

  function placesOf(level: number) {
    const one = tiles?.levels[level]
    const area = spread()
    if (!tiles || !one || !area) return []
    const { tileSize } = tiles
    const [wide, high] = [
      (tileSize * area.width) / one.width,
      (tileSize * area.height) / one.height,
    ]
    const first = (at: number, start: number, side: number) =>
      Math.max(0, Math.floor((at - start) / side))
    const last = (at: number, start: number, side: number, count: number) =>
      Math.min(count - 1, Math.floor((at - start) / side))
    const found: { key: string; x: number; y: number; area: Area; far: number }[] = []
    const [right, bottom] = [left + canvas.width / scale, top + canvas.height / scale]
    for (let y = first(top, area.y, high); y <= last(bottom, area.y, high, one.rows); y++)
      for (let x = first(left, area.x, wide); x <= last(right, area.x, wide, one.columns); x++) {
        const place = { x: area.x + x * wide, y: area.y + y * high, width: wide, height: high }
        const far = Math.hypot(
          place.x + wide / 2 - (left + right) / 2,
          place.y + high / 2 - (top + bottom) / 2,
        )
        found.push({ key: `${level}/${x}/${y}`, x, y, area: place, far })
      }
    return found.sort((a, b) => a.far - b.far)
  }
  const countOf = (level: number) => placesOf(level).length

  function drawBitmap(bitmap: ImageBitmap, area: Area, share = { width: 1, height: 1 }) {
    if (!context) return
    // Whole pixels, so that no line shows between two tiles.
    const x0 = Math.round((area.x - left) * scale)
    const y0 = Math.round((area.y - top) * scale)
    const x1 = Math.round((area.x + area.width * share.width - left) * scale)
    const y1 = Math.round((area.y + area.height * share.height - top) * scale)
    context.imageSmoothingEnabled = (x1 - x0) / bitmap.width < 2
    context.drawImage(bitmap, x0, y0, x1 - x0, y1 - y0)
  }

  function paint() {
    waiting = false
    frame++
    if (!context) return
    context.clearRect(0, 0, canvas.width, canvas.height)
    if (!picture) return
    drawBitmap(picture.bitmap, spreadOf(picture))
    const level = levelFor()
    const wanted = new Set<string>()
    if (level !== undefined && tiles) {
      for (const place of placesOf(level)) {
        wanted.add(place.key)
        const entry = held.get(place.key)
        if (entry?.bitmap) {
          entry.used = frame
          const { width, height } = entry.bitmap
          const { tileSize } = tiles
          drawBitmap(entry.bitmap, place.area, {
            width: width / tileSize,
            height: height / tileSize,
          })
        } else if (!entry) ask(level, place)
      }
    }
    for (const [key, { bitmap, stop }] of held)
      if (!bitmap && !wanted.has(key)) {
        stop.abort()
        held.delete(key)
      }
    if (held.size > mostTiles) {
      const old = [...held]
        .filter(([key]) => !wanted.has(key))
        .sort((a, b) => a[1].used - b[1].used)
      for (const [key, { bitmap }] of old.slice(0, held.size - mostTiles)) {
        bitmap?.close()
        held.delete(key)
      }
    }
    drawMarks(context)
  }

  function ask(level: number, { key, x, y }: { key: string; x: number; y: number }) {
    const entry: Held = { stop: new AbortController(), used: frame }
    held.set(key, entry)
    events.tile(level, x, y, entry.stop.signal).then(
      (bitmap) => {
        if (held.get(key) !== entry) return bitmap.close()
        entry.bitmap = bitmap
        redraw()
        events.changed()
      },
      () => {
        if (held.get(key) === entry) held.delete(key)
      },
    )
  }

  function drawMarks(to: CanvasRenderingContext2D) {
    to.font = `600 ${12 * ratio}px ui-sans-serif, system-ui, sans-serif`
    const box = ({ x, y, width, height }: Area, color: string) => {
      const pad = 3 * ratio
      const [a, b] = [(x - left) * scale - pad, (y - top) * scale - pad]
      const [w, h] = [width * scale + 2 * pad, height * scale + 2 * pad]
      to.lineWidth = 4 * ratio
      to.strokeStyle = 'rgba(0, 0, 0, 0.65)'
      to.strokeRect(a, b, w, h)
      to.lineWidth = 2 * ratio
      to.strokeStyle = color
      to.strokeRect(a, b, w, h)
      return [a, b] as const
    }
    const tag = (text: string, x: number, y: number) => {
      const wide = to.measureText(text).width + 10 * ratio
      const high = 18 * ratio
      const up = y - high < 0 ? 0 : y - high
      to.fillStyle = '#5942d9'
      to.fillRect(x, up, wide, high)
      to.fillStyle = '#fff'
      to.fillText(text, x + 5 * ratio, up + 13 * ratio)
    }
    const place = (area: Area) => (picture ? shownAt(picture, area) : area)
    for (const mark of marks) {
      const [x, y] = box(place(mark), '#ffca58')
      if (mark.label) tag(mark.label, x - ratio, y)
    }
    if (drawing?.from && drawing.to) box(between(drawing.from, drawing.to), '#ffca58')
    for (const [i, point] of points.entries()) {
      const { x, y } = place({ ...point, width: 1, height: 1 })
      const [a, b] = [(x + 0.5 - left) * scale, (y + 0.5 - top) * scale]
      const reach = 9 * ratio
      for (const [width, color] of [
        [4 * ratio, 'rgba(0, 0, 0, 0.65)'],
        [2 * ratio, '#ffca58'],
      ] as const) {
        to.lineWidth = width
        to.strokeStyle = color
        to.beginPath()
        to.moveTo(a - reach, b)
        to.lineTo(a + reach, b)
        to.moveTo(a, b - reach)
        to.lineTo(a, b + reach)
        to.stroke()
      }
      tag('AB'[i] ?? '', a + 6 * ratio, b - 6 * ratio)
    }
  }

  function redraw() {
    if (!waiting) requestAnimationFrame(paint)
    waiting = true
  }

  const whole = ({ x, y }: Pixel) => ({ x: Math.floor(x), y: Math.floor(y) })
  function between(from: Pixel, to: Pixel): Area {
    const area = spread() ?? { x: 0, y: 0, width: 1, height: 1 }
    const inside = (value: number, start: number, length: number) =>
      Math.round(Math.min(start + length, Math.max(start, value)))
    const [x0, x1] = [from.x, to.x].map((x) => inside(x, area.x, area.width)).sort((a, b) => a - b)
    const [y0, y1] = [from.y, to.y].map((y) => inside(y, area.y, area.height)).sort((a, b) => a - b)
    const [x = 0, y = 0] = [x0, y0]
    return { x, y, width: Math.max(1, (x1 ?? 0) - x), height: Math.max(1, (y1 ?? 0) - y) }
  }

  function zoom(factor: number, at: Pixel = { x: canvas.width / 2, y: canvas.height / 2 }) {
    if (!picture) return
    fitted = false
    const least = Math.min(fitScale(spreadOf(picture)), ratio) / 2
    const next = Math.min(largestZoom * ratio, Math.max(least, scale * factor))
    left += at.x / scale - at.x / next
    top += at.y / scale - at.y / next
    scale = next
    hold()
    redraw()
    events.changed()
  }

  function move(x: number, y: number) {
    fitted = false
    left -= x / scale
    top -= y / scale
    hold()
    redraw()
    events.changed()
  }

  /** Where the pointer is, in pixels of the canvas. */
  const at = ({ offsetX, offsetY }: MouseEvent): Pixel => ({
    x: offsetX * ratio,
    y: offsetY * ratio,
  })
  const pointers = new Map<number, Pixel>()
  let moved = 0

  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault()
      const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 24 : 1
      zoom(Math.exp((-event.deltaY * lines) / (event.ctrlKey ? 100 : 400)), at(event))
    },
    { passive: false },
  )
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button) return
    canvas.setPointerCapture(event.pointerId)
    pointers.set(event.pointerId, at(event))
    moved = 0
    if (drawing) {
      drawing.from = toPlace(at(event))
      drawing.to = drawing.from
    }
  })
  canvas.addEventListener('pointermove', (event) => {
    const now = at(event)
    const before = pointers.get(event.pointerId)
    if (!before) {
      const place = insideOf(toPlace(now))
      return events.hover(place && stored(place), place && shareOf(place))
    }
    pointers.set(event.pointerId, now)
    const [dx, dy] = [now.x - before.x, now.y - before.y]
    moved += Math.hypot(dx, dy)
    if (drawing) {
      drawing.to = toPlace(now)
      return redraw()
    }
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1]
    if (other) {
      const middle = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 }
      const apart = Math.hypot(now.x - other.x, now.y - other.y)
      zoom(apart / Math.max(1, Math.hypot(before.x - other.x, before.y - other.y)), middle)
      move(dx / 2, dy / 2)
    } else move(dx, dy)
  })
  const release = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId) || event.type === 'pointercancel') return
    if (drawing) {
      const { from, to, done } = drawing
      if (from && to && moved > 4 * ratio) done(between(from, to))
      return
    }
    const place = insideOf(toPlace(at(event)))
    if (moved < 4 * ratio && place) events.click(stored(place))
  }
  canvas.addEventListener('pointerup', release)
  canvas.addEventListener('pointercancel', release)
  canvas.addEventListener('pointerleave', () => events.hover(undefined))
  canvas.addEventListener('dblclick', (event) => zoom(event.shiftKey ? 0.5 : 2, at(event)))
  canvas.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const step = 60 * ratio
    const actions: Readonly<Record<string, () => void>> = {
      ArrowLeft: () => move(step, 0),
      ArrowRight: () => move(-step, 0),
      ArrowUp: () => move(0, step),
      ArrowDown: () => move(0, -step),
      '+': () => zoom(1.5),
      '=': () => zoom(1.5),
      '-': () => zoom(1 / 1.5),
      '0': showAll,
      '1': actualSize,
      Escape: () => drawing?.done(undefined),
      Enter: () => {
        const place = insideOf(toPlace({ x: canvas.width / 2, y: canvas.height / 2 }))
        if (place && !drawing) events.click(stored(place))
      },
    }
    const action = actions[event.key]
    if (!action) return
    event.preventDefault()
    action()
  })

  /** A pixel of the screen place as a pixel of the file. */
  function stored(place: Pixel): Pixel {
    if (!picture) return place
    const { x, y } = storedAt(picture, { ...place, width: 1, height: 1 })
    return { x, y }
  }
  function shareOf({ x, y }: Pixel): Pixel {
    const area = spread() ?? { x: 0, y: 0, width: 1, height: 1 }
    return { x: (x + 0.5 - area.x) / area.width, y: (y + 0.5 - area.y) / area.height }
  }

  function insideOf(place: Pixel): Pixel | undefined {
    const area = spread()
    if (!area) return undefined
    const { x, y } = whole(place)
    const fits = x >= area.x && y >= area.y && x < area.x + area.width && y < area.y + area.height
    return fits ? { x, y } : undefined
  }

  function actualSize() {
    zoom(ratio / scale)
  }

  function forget() {
    for (const { bitmap, stop } of held.values()) {
      stop.abort()
      bitmap?.close()
    }
    held.clear()
  }

  new ResizeObserver(() => {
    const { clientWidth, clientHeight } = canvas
    ratio = Math.min(3, window.devicePixelRatio || 1)
    const [width, height] = [Math.round(clientWidth * ratio), Math.round(clientHeight * ratio)]
    if (!width || !height || (width === canvas.width && height === canvas.height)) return
    const middle = toPlace({ x: canvas.width / 2, y: canvas.height / 2 })
    canvas.width = width
    canvas.height = height
    if (fitted) return showAll()
    left = middle.x - width / scale / 2
    top = middle.y - height / scale / 2
    paint()
  }).observe(canvas)

  return {
    show(next) {
      const old = picture
      picture = next
      if (old && old.bitmap !== next?.bitmap) old.bitmap.close()
      const [before, after] = [old, next].map((one) => one && spreadOf(one))
      // Keep the place on the screen, unless other pixels are shown now.
      if (!same(before, after) && (fitted || !old)) showAll()
      else redraw()
    },
    tiles(next) {
      forget()
      tiles = next
      redraw()
    },
    showAll,
    zoom,
    actualSize,
    mark(next) {
      marks = next
      redraw()
    },
    points(next) {
      points = next
      redraw()
    },
    goTo(area) {
      const { x, y, width, height } = picture ? shownAt(picture, area) : area
      const [across, down] = [canvas.width / scale, canvas.height / scale]
      // A mark of a few screen pixels cannot be seen.
      const size = Math.max(width, height) * scale
      if (size < 24 * ratio) zoom((24 * ratio) / size)
      const [wide, high] =
        size < 24 * ratio ? [canvas.width / scale, canvas.height / scale] : [across, down]
      const seen = x >= left && y >= top && x + width <= left + wide && y + height <= top + high
      if (!seen) {
        fitted = false
        left = x + width / 2 - wide / 2
        top = y + height / 2 - high / 2
        hold()
      }
      redraw()
      events.changed()
    },
    draw() {
      drawing?.done(undefined)
      canvas.classList.add('drawing')
      canvas.focus()
      return new Promise((resolve) => {
        drawing = {
          done(area) {
            drawing = undefined
            canvas.classList.remove('drawing')
            redraw()
            resolve(area && picture ? storedAt(picture, area) : undefined)
          },
        }
      })
    },
    visible() {
      const area = spread()
      if (!area) return undefined
      const [x, y] = [Math.max(area.x, left), Math.max(area.y, top)]
      const right = Math.min(area.x + area.width, left + canvas.width / scale)
      const bottom = Math.min(area.y + area.height, top + canvas.height / scale)
      return {
        x: Math.floor(x),
        y: Math.floor(y),
        width: Math.max(1, Math.round(right - x)),
        height: Math.max(1, Math.round(bottom - y)),
      }
    },
    coarse: () => !!picture && picture.scale * scale > 1.1,
    scale: () => scale / ratio,
    exact() {
      const level = levelFor()
      if (level === undefined) return picture?.exact ?? false
      return (
        !!tiles?.levels[level]?.exact && placesOf(level).every(({ key }) => held.get(key)?.bitmap)
      )
    },
    redraw,
  }
}
