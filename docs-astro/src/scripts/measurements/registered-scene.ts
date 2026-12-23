import type { Landmark } from '../../../../src/analysis/registered/fit.ts'
import { mapPoint } from '../../../../src/analysis/registered/frame.ts'
import {
  boundaries,
  button,
  canvas,
  element,
  label,
  menu,
  setPolygon,
  setRectangle,
  value,
} from './registered-controls.ts'
import type { Acquisition, Plane, Point, Preview } from './registered-model.ts'
import {
  drawMap,
  location,
  type Mode,
  position,
  reveal,
  type Side,
  visiblePoint,
} from './registered-plots.ts'
import { displayTrace, patchInfo } from './registered-readout.ts'

const sides = ['image', 'detector'] as const
const modes = ['alignment', 'spectrum', 'patches'] as const
export type Workspace = {
  data: Acquisition | undefined
  result: Preview | undefined
  pairs: Landmark[]
  mode: Mode
}
function points() {
  try {
    return boundaries().filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
  } catch {
    return []
  }
}
function nearest(
  plane: Plane,
  positions: readonly (Point | undefined)[],
  p: Point,
  radius: number,
) {
  let index = -1
  for (const [i, q] of positions.entries()) {
    if (!q || !visiblePoint(plane, q)) continue
    const distance = Math.hypot(q.x - p.x, q.y - p.y)
    if (distance <= radius) {
      index = i
      radius = distance
    }
  }
  return index
}

export function scene(
  state: Workspace,
  changed: () => void,
  edit: () => void,
  invalid: () => void,
) {
  let cursor: { side: Side; point: Point } | undefined
  let drawing = false
  let panning = false
  let moving: ((point: Point) => void) | undefined
  let frame = 0
  // Scrolling a plane beneath a stationary mouse can dispatch pointermove.
  // Keep keyboard ownership until the pointer actually moves or presses.
  let keyboard = false
  let pointerX: number | undefined
  let pointerY: number | undefined
  document.addEventListener(
    'pointermove',
    (event) => {
      if (!event.isPrimary) return
      if (event.clientX !== pointerX || event.clientY !== pointerY) keyboard = false
      pointerX = event.clientX
      pointerY = event.clientY
    },
    true,
  )
  function cursorAt(side: Side) {
    if (!cursor) return
    if (side === cursor.side) return cursor.point
    const map = state.result?.job.alignment
    if (map) return mapPoint(side === 'image' ? map.inverse : map.forward, cursor.point)
    return
  }
  function render() {
    frame = 0
    const { data, result, mode, pairs } = state
    const polygon = points()
    for (const side of sides) {
      const plane = data?.[side],
        other = data?.[side === 'image' ? 'detector' : 'image']
      const view = canvas(side)
      view.hidden = !plane
      element(`${side}-empty`).hidden = !!plane
      const current = cursorAt(side)
      label(`${side}-position`, plane && current ? location(plane.frame, current) : 'No position')
      if (!plane) {
        label(`${side}-size`, '')
        label(
          `${side}-empty`,
          !data
            ? 'No preview'
            : side === 'image'
              ? data.inspection.pairs.length > 1
                ? 'Choose an image above'
                : 'No valid image'
              : 'No spatial count map',
        )
        continue
      }
      label(
        `${side}-size`,
        `${plane.width} × ${plane.height}${plane.width !== plane.frame.width || plane.height !== plane.frame.height ? ` at (${plane.x}, ${plane.y})` : ''}`,
      )
      drawMap(view, {
        side,
        plane,
        mode,
        channel: Number(menu('channel').value),
        overlay: value('overlay') / 100,
        patch: value('patch') - 1,
        show: menu('show').value,
        ...(current ? { cursor: current } : {}),
        ...(other ? { other } : {}),
        ...(result ? { result } : {}),
        landmarks: pairs,
        polygon,
      })
    }
  }
  function redraw() {
    if (!frame) frame = requestAnimationFrame(render)
  }
  function refresh() {
    const { data, result, mode } = state
    if (data) displayTrace(data, result)
    else element('trace').hidden = true
    element('patch-detail').hidden = !result?.job.patches
    if (mode === 'patches' && result && data?.image) patchInfo(result, data.image)
    redraw()
  }
  function polygon(active: boolean) {
    drawing = active
    button('finish').hidden = button('undo').hidden = !active
    button('draw').hidden = active
    if (panning) {
      label('gesture', 'Drag either plane to pan. Turn off Pan to edit.')
      return
    }
    label(
      'gesture',
      state.mode === 'patches'
        ? 'Select a patch by number. Compare its padded input and valid core on the image.'
        : state.mode === 'alignment'
          ? 'Drag a numbered point on either plane or edit its coordinates. Squares are held out. Circles are fitted. The dashed boundary marks the overlap.'
          : active
            ? 'Click the microscope image at each vertex and choose Finish. Or enter the vertices below.'
            : menu('shape').value === 'polygon'
              ? 'Drag a vertex on the microscope image. Choose Draw polygon to start over.'
              : 'Drag on the microscope image to select a rectangle. Use arrow keys on either plane to move the cursor.',
    )
  }
  function tab(mode: Mode) {
    state.mode = mode
    for (const m of modes) {
      button(`tab-${m}`).setAttribute('aria-pressed', String(mode === m))
      element(m).hidden = m !== mode
    }
    label(
      'legend-detail',
      mode === 'alignment'
        ? '○ Fit · □ Checkpoint'
        : mode === 'patches'
          ? 'Yellow input · green core'
          : '',
    )
    polygon(false)
    refresh()
  }
  for (const mode of modes) button(`tab-${mode}`).onclick = () => tab(mode)
  function pan(active: boolean) {
    panning = active
    button('pan').setAttribute('aria-pressed', String(active))
    for (const side of sides) canvas(side).toggleAttribute('data-pan', active)
    polygon(drawing)
  }
  button('pan').onclick = () => pan(!panning)
  function zoom() {
    const factor = Number(menu('zoom').value)
    button('pan').hidden = factor === 1
    if (factor === 1) pan(false)
    for (const side of sides) {
      const view = canvas(side)
      view.style.width = view.style.height = `${factor * 100}%`
      view.parentElement?.scrollTo(0, 0)
    }
    redraw()
  }
  function reset() {
    moving = undefined
    polygon(false)
    cursor = state.data?.image
      ? {
          side: 'image',
          point: {
            x: state.data.image.x + state.data.image.width * 0.45,
            y: state.data.image.y + state.data.image.height * 0.5,
          },
        }
      : undefined
    menu('zoom').value = '1'
    zoom()
    refresh()
  }

  button('draw').onclick = () => {
    pan(false)
    polygon(true)
    setPolygon([])
    invalid()
    canvas('image').focus()
  }
  button('undo').onclick = () => {
    setPolygon(points().slice(0, -1))
    invalid()
  }
  button('finish').onclick = () => {
    polygon(false)
    changed()
    button('draw').focus()
  }
  menu('zoom').onchange = zoom
  menu('show').onchange = redraw
  const overlay = element('overlay')
  overlay.oninput = () => {
    label('alpha', `${value('overlay')}%`)
    redraw()
  }
  element('patch').onchange = refresh
  element('bin').oninput = () => {
    if (state.data) displayTrace(state.data, state.result)
  }

  for (const side of sides) {
    const view = canvas(side)
    const key = side === 'image' ? 'from' : 'to'
    let drag: ((event: PointerEvent) => void) | undefined
    view.onkeydown = (event) => {
      const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
      const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
      if (!dx && !dy) return
      event.preventDefault()
      const plane = state.data?.[side]
      if (!plane) return
      const current = cursorAt(side) ?? { x: 0.5, y: 0.5 }
      keyboard = true
      cursor = {
        side,
        point: {
          x: Math.max(
            plane.x + 0.5,
            Math.min(plane.x + plane.width - 0.5, Math.floor(current.x) + 0.5 + dx),
          ),
          y: Math.max(
            plane.y + 0.5,
            Math.min(plane.y + plane.height - 0.5, Math.floor(current.y) + 0.5 + dy),
          ),
        },
      }
      for (const target of sides) {
        const layer = state.data?.[target]
        const point = cursorAt(target)
        if (layer && point) {
          // Keyboard feedback must not wait for the next canvas paint.
          label(`${target}-position`, location(layer.frame, point))
          reveal(canvas(target), layer, point)
        }
      }
      redraw()
    }
    view.onpointerdown = (e) => {
      const plane = state.data?.[side]
      if (!e.isPrimary || e.button !== 0 || !plane) return
      keyboard = false
      if (panning) {
        const viewport = view.parentElement
        // Let touch devices use native scrolling, including momentum.
        if (!viewport || e.pointerType === 'touch') return
        view.setPointerCapture(e.pointerId)
        const x = viewport.scrollLeft + e.clientX
        const y = viewport.scrollTop + e.clientY
        drag = (event) => viewport.scrollTo(x - event.clientX, y - event.clientY)
        return
      }
      const start = position(view, plane, e)
      view.setPointerCapture(e.pointerId)
      cursor = { side, point: start }
      redraw()
      const radius =
        18 /
        Math.min((view.clientWidth - 52) / plane.width, (view.clientHeight - 32) / plane.height)
      if (state.mode === 'alignment') {
        const i = nearest(
          plane,
          state.pairs.map((p) => (p.role === 'disabled' ? undefined : p[key])),
          start,
          radius,
        )
        const current = state.pairs[i]
        if (current)
          moving = (p) => {
            state.pairs[i] = {
              ...current,
              [key]: { x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 },
            }
            edit()
            invalid()
          }
      } else if (state.mode === 'spectrum' && side === 'image') {
        if (menu('shape').value === 'polygon') {
          const vertices = points()
          if (drawing) {
            setPolygon([
              ...vertices,
              { x: Math.round(start.x * 10) / 10, y: Math.round(start.y * 10) / 10 },
            ])
            invalid()
          } else {
            const index = nearest(plane, vertices, start, radius)
            if (index >= 0)
              moving = (p) => {
                vertices[index] = { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }
                setPolygon(vertices)
                invalid()
              }
          }
        } else {
          const a = Math.round(start.x),
            b = Math.round(start.y)
          moving = (p) => {
            const x = Math.round(p.x),
              y = Math.round(p.y)
            if (a === x || b === y) return
            setRectangle(Math.min(a, x), Math.min(b, y), Math.abs(x - a), Math.abs(y - b))
            invalid()
          }
        }
      }
    }
    view.onpointermove = (e) => {
      const plane = state.data?.[side]
      if (!e.isPrimary || !plane || (keyboard && !e.buttons)) return
      if (panning) {
        if (view.hasPointerCapture(e.pointerId)) drag?.(e)
        return
      }
      const p = position(view, plane, e)
      cursor = { side, point: p }
      if (view.hasPointerCapture(e.pointerId)) moving?.(p)
      redraw()
    }
    const release = (event: PointerEvent) => {
      if (!event.isPrimary) return
      drag = undefined
      if (!moving) return
      moving = undefined
      changed()
    }
    view.onpointerup = release
    view.onpointercancel = release
    view.onlostpointercapture = release
  }
  new ResizeObserver(refresh).observe(element('image').closest('figure') ?? canvas('image'))
  return { reset, tab, refresh, polygon }
}
