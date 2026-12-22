// A viewer without a library. Drag to move, turn the wheel to zoom.
//
//   const view = await openView(worker, { input: file })
//   showView(canvas, view)
import type { WorkerView } from './client.ts'
import type { BitmapTile } from './worker.ts'

interface Held {
  tile?: BitmapTile
  readonly stop: AbortController
  /** The last picture that used it. */
  used: number
}

export function showView(canvas: HTMLCanvasElement, view: WorkerView, most = 256) {
  const { width, height, tileSize, levels } = view
  const context = canvas.getContext('2d')
  const held = new Map<string, Held>()
  let scale = Math.min(canvas.width / width, canvas.height / height)
  // The full-resolution position at the top left of the canvas.
  let left = (width - canvas.width / scale) / 2
  let top = (height - canvas.height / scale) / 2
  let picture = 0
  let waiting = false

  /** The smallest level with a pixel for each pixel of the screen. */
  const best = () =>
    Math.max(0, Math.min(levels.length - 1, Math.floor(Math.log2(1 / scale) + 0.05)))

  /** Tiles of a level on the screen, from the edge to the middle. The last request goes first. */
  function onScreen(level: number) {
    const { columns = 0, rows = 0 } = levels[level] ?? {}
    const side = tileSize * 2 ** level
    const across = left + canvas.width / scale / 2
    const down = top + canvas.height / scale / 2
    const found: { x: number; y: number; key: string; far: number }[] = []
    const right = Math.min(columns - 1, Math.floor((left + canvas.width / scale) / side))
    const bottom = Math.min(rows - 1, Math.floor((top + canvas.height / scale) / side))
    for (let y = Math.max(0, Math.floor(top / side)); y <= bottom; y++)
      for (let x = Math.max(0, Math.floor(left / side)); x <= right; x++) {
        const far = Math.hypot((x + 0.5) * side - across, (y + 0.5) * side - down)
        found.push({ x, y, key: `${level}/${x}/${y}`, far })
      }
    return found.sort((a, b) => b.far - a.far)
  }

  function paint() {
    waiting = false
    picture++
    const wanted = new Set<string>()
    const target = best()
    // The smallest level stays behind the others, so that no place is ever empty.
    for (const level of new Set([target, levels.length - 1]))
      for (const { x, y, key } of onScreen(level)) {
        wanted.add(key)
        if (held.has(key)) continue
        const stop = new AbortController()
        const entry: Held = { stop, used: picture }
        held.set(key, entry)
        view.tile({ level, x, y, signal: stop.signal }).then(
          (tile) => {
            entry.tile = tile
            draw()
          },
          () => held.delete(key),
        )
      }
    for (const [key, { tile, stop }] of held)
      if (!tile && !wanted.has(key)) stop.abort(new Error('It left the screen'))
    context?.clearRect(0, 0, canvas.width, canvas.height)
    for (let level = levels.length - 1; level >= target; level--) {
      const size = 2 ** level * scale
      for (const { x, y, key } of onScreen(level)) {
        const entry = held.get(key)
        if (!entry?.tile) continue
        entry.used = picture
        const { bitmap, width, height } = entry.tile
        // Whole pixels, so that no line shows between two tiles.
        const from = (at: number, start: number) => Math.round(at * size - start * scale)
        const [x0, y0] = [from(x * tileSize, left), from(y * tileSize, top)]
        const [x1, y1] = [from(x * tileSize + width, left), from(y * tileSize + height, top)]
        context?.drawImage(bitmap, x0, y0, x1 - x0, y1 - y0)
      }
    }
    const old = [...held].filter(([, { tile, used }]) => tile && used < picture)
    old.sort(([, a], [, b]) => a.used - b.used)
    for (const [key, { tile }] of old.slice(0, Math.max(0, held.size - most))) {
      tile?.bitmap.close()
      held.delete(key)
    }
  }
  function draw() {
    if (!waiting) requestAnimationFrame(paint)
    waiting = true
  }

  function zoom(factor: number, x = canvas.width / 2, y = canvas.height / 2) {
    const next = Math.min(8, scale * factor)
    left += x / scale - x / next
    top += y / scale - y / next
    scale = next
    draw()
  }
  function move(x: number, y: number) {
    left -= x / scale
    top -= y / scale
    draw()
  }
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault()
    zoom(Math.exp(-event.deltaY / 300), event.offsetX, event.offsetY)
  })
  canvas.addEventListener('pointerdown', ({ pointerId }) => canvas.setPointerCapture(pointerId))
  canvas.addEventListener('pointermove', ({ buttons, movementX, movementY }) => {
    if (buttons) move(movementX, movementY)
  })
  draw()
  return {
    zoom,
    move,
    /** True when the screen shows every tile at its best level. */
    complete: () => !waiting && onScreen(best()).every(({ key }) => held.get(key)?.tile),
  }
}
