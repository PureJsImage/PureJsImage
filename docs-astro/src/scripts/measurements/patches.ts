import { isDedicatedWorkerMessage } from '../worker-message.ts'
import type { PatchReply, Reconstruction } from './patches-runtime.ts'

const count = new Intl.NumberFormat('en-US').format
const modes = ['original', 'stitched', 'difference'] as const
type Mode = (typeof modes)[number]
type Selection = 'image76' | File[]

function element(id: string) {
  const node = document.getElementById(`patch-${id}`)
  if (!node) throw new Error(`Missing patch control ${id}.`)
  return node
}
function input(id: string) {
  const node = element(id)
  if (!(node instanceof HTMLInputElement)) throw new Error('Missing patch input.')
  return node
}
function label(id: string, text: string) {
  element(id).textContent = text
}

export function startPatches() {
  const plot = element('canvas')
  if (!(plot instanceof HTMLCanvasElement)) throw new Error('Missing patch canvas.')
  const canvas = plot
  const cursor = element('cursor')
  const files = input('files')
  const image = input('image'),
    outlines = input('outlines'),
    seams = input('seams')
  let active: Worker | undefined, data: Reconstruction | undefined
  let keyboardCursor = false
  let selection: Selection = 'image76'
  let mode: Mode = 'original',
    whole = false,
    focus = 0
  let left = 0,
    top = 0,
    x = 0,
    y = 0

  function inspect(px: number, py: number) {
    if (!data) return
    const { width, mask, signal } = data
    x = Math.max(left, Math.min(px, left + canvas.width - 1))
    y = Math.max(top, Math.min(py, top + canvas.height - 1))
    cursor.style.left = `${(100 * (x - left + 0.5)) / canvas.width}%`
    cursor.style.top = `${(100 * (y - top + 0.5)) / canvas.height}%`
    const i = y * width + x
    const value = (plane: Reconstruction['signal']) =>
      plane.covered[i] ? `${plane.original[i]} → ${plane.stitched[i]}` : 'uncovered'
    label('position', `(${x}, ${y}) · Signal ${value(signal)} · ID ${value(mask)}`)
  }

  function draw() {
    if (!data) return
    const { mask, signal, width, height, crossings } = data
    const center = crossings[focus]
    const zoom = center && !whole
    canvas.width = zoom ? Math.min(168, width) : width
    canvas.height = zoom ? Math.min(112, height) : height
    left = zoom ? Math.max(0, Math.min(center.x - 84, width - canvas.width)) : 0
    top = zoom ? Math.max(0, Math.min(center.y - 56, height - canvas.height)) : 0
    element('picture').style.maxWidth = `${(560 * canvas.width) / canvas.height}px`
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable.')
    const frame = context.createImageData(canvas.width, canvas.height)
    const rgb = frame.data
    const diff = mode === 'difference'
    const ids = mode === 'stitched' ? mask.stitched : mask.original
    const values = mode === 'stitched' ? signal.stitched : signal.original
    const selected = center && mask.original[center.y * width + center.x]
    const low = selection === 'image76' ? 150 : 0
    const high = selection === 'image76' ? 1000 : Math.max(1, data.peak)
    const gain = 1 / (high - low)
    const showLabels = outlines.checked,
      showImage = image.checked
    for (let row = top, out = 0; row < top + canvas.height; row++) {
      for (let col = left; col < left + canvas.width; col++, out += 4) {
        const i = row * width + col
        const id = ids[i]
        if (!mask.covered[i] || !signal.covered[i]) {
          rgb[out] = 255
          rgb[out + 1] = 204
        } else if (diff) {
          if (mask.original[i] !== mask.stitched[i] || signal.original[i] !== signal.stitched[i]) {
            rgb[out] = 255
            rgb[out + 2] = 80
          }
        } else if (
          showLabels &&
          id &&
          (col === 0 ||
            row === 0 ||
            col === width - 1 ||
            row === height - 1 ||
            ids[i - 1] !== id ||
            ids[i + 1] !== id ||
            ids[i - width] !== id ||
            ids[i + width] !== id)
        ) {
          rgb[out] = id === selected ? 255 : 57
          rgb[out + 1] = 251
          rgb[out + 2] = id === selected ? 110 : 197
        } else {
          const t = showImage ? Math.max(0, Math.min(1, ((values[i] ?? 0) - low) * gain)) : 0
          rgb[out] = 7 + 232 * t
          rgb[out + 1] = 13 + 211 * t
          rgb[out + 2] = 35 + 300 * t
        }
        rgb[out + 3] = 255
      }
    }
    context.putImageData(frame, 0, 0)
    const corners = element('corners')
    // Corner badges can cross the seam if the zoom is clipped by an image edge.
    corners.hidden =
      !zoom || diff || !seams.checked || center.x - left !== 84 || center.y - top !== 56
    if (center && !corners.hidden) {
      // Cores arrive in row order. At a crossing, the center belongs to the lower right.
      const right = mask.cores.indexOf(center)
      const columns = mask.cores.filter((core) => core.y === 0).length
      const numbers = [right - columns, right - columns + 1, right, right + 1]
      for (const [i, node] of corners.querySelectorAll('span').entries()) {
        node.textContent = `Core ${numbers[i]}`
      }
    }
    if (!diff && seams.checked) {
      context.strokeStyle = '#ffb345'
      context.lineWidth = zoom ? 1.5 : 2
      context.setLineDash(zoom ? [3, 2] : [12, 8])
      context.beginPath()
      for (const core of mask.cores) {
        if (core.y === 0 && core.x) {
          context.moveTo(core.x - left, 0)
          context.lineTo(core.x - left, canvas.height)
        }
        if (core.x === 0 && core.y) {
          context.moveTo(0, core.y - top)
          context.lineTo(canvas.width, core.y - top)
        }
      }
      context.stroke()
    }
    let legend = diff
      ? 'Black means unchanged. Pink marks changes.'
      : `Display window ${low}–${count(high)}. ID 0 is background.`
    if (!diff && seams.checked) legend += ' Dashed lines separate core owners.'
    if (data.uncovered) legend += ' Yellow marks missing coverage.'
    label('scale', legend)
    label('zoom', whole ? 'Show crossing' : 'Whole frame')
    element('zoom').hidden = !center
    element('overlays').hidden = diff
    for (const key of modes) element(key).setAttribute('aria-pressed', String(key === mode))
    inspect(x, y)
  }

  function showCrossing() {
    if (!data) return
    const { mask, width, height, before, after, crossings } = data
    const center = crossings[focus]
    element('focus').hidden = !center
    x = center?.x ?? Math.floor(width / 2)
    y = center?.y ?? Math.floor(height / 2)
    if (center) {
      const id = mask.original[y * width + x] ?? 0
      const owners = element('owners')
      owners.replaceChildren()
      for (const [i, core] of mask.cores.entries()) {
        const owned = core.counts[id]
        if (!owned) continue
        const box = document.createElement('span')
        box.textContent = `Core ${i + 1} · ${count(owned)} px`
        owners.append(box)
      }
      label('title', `ID ${id} at (${x}, ${y})`)
      label('area', `${count(before[id] ?? 0)} original pixels → ${count(after[id] ?? 0)} stitched`)
      element('next').hidden = crossings.length < 2
    }
    draw()
  }

  function show(result: Reconstruction) {
    data = result
    const { width, height, mask, changed, uncovered, foreground, before, after } = result
    mode = 'original'
    keyboardCursor = false
    whole = false
    focus = 0
    image.checked = outlines.checked = seams.checked = true
    label('frame', `Full frame · ${count(width * height)} pixels`)
    label('ids', `${before.filter(Boolean).length} → ${after.filter(Boolean).length}`)
    label('foreground', count(foreground))
    label('changed', count(changed))
    label('uncovered', count(uncovered))
    label(
      'plan',
      `${mask.cores.length} patches per plane, 256 × 256 each. The outer 16 pixels on each side form a halo. The interiors overlap by 32 pixels.`,
    )
    label(
      'status',
      `${selection === 'image76' ? 'SiR-DNA and manual labels' : 'Local image and labels'} · ${width} × ${height}`,
    )
    element('content').hidden = false
    showCrossing()
  }

  function stop() {
    active?.terminate()
    active = undefined
    element('cancel').hidden = true
  }
  function failed(message: string) {
    stop()
    label('status', message)
    element('retry').hidden = false
  }
  function open(source: Selection) {
    stop()
    data = undefined
    selection = source
    const example = source === 'image76'
    element('example').setAttribute('aria-pressed', String(example))
    element('credit').hidden = !example
    element('content').hidden = element('retry').hidden = true
    element('cancel').hidden = false
    label('status', example ? 'Reconstructing both TIFFs…' : 'Checking the local pair…')
    try {
      const worker = new Worker(new URL('./patches-worker.ts', import.meta.url), { type: 'module' })
      active = worker
      worker.onmessage = (event: MessageEvent<PatchReply>) => {
        if (worker !== active || !isDedicatedWorkerMessage(event)) return
        stop()
        if ('error' in event.data) failed(event.data.error)
        else show(event.data.result)
      }
      worker.onerror = () => {
        if (worker === active) failed('Could not run the patch worker.')
      }
      worker.postMessage(source)
    } catch {
      failed('Could not start the patch worker.')
    }
  }
  element('example').onclick = () => open('image76')
  element('cancel').onclick = () => failed('Canceled.')
  element('retry').onclick = () => open(selection)
  element('local').onclick = () => files.click()
  files.onchange = () => {
    if (files.files?.length) open(Array.from(files.files))
    files.value = ''
  }
  const lab = document.getElementById('image76')
  lab?.addEventListener('dragover', (event) => event.preventDefault())
  lab?.addEventListener('drop', (event) => {
    event.preventDefault()
    if (event.dataTransfer?.files.length) open(Array.from(event.dataTransfer.files))
  })
  for (const key of modes)
    element(key).onclick = () => {
      mode = key
      draw()
    }
  for (const control of [image, outlines, seams]) control.onchange = draw
  element('zoom').onclick = () => {
    whole = !whole
    showCrossing()
  }
  element('next').onclick = () => {
    if (!data?.crossings.length) return
    focus = (focus + 1) % data.crossings.length
    whole = false
    showCrossing()
  }
  canvas.onpointerdown = canvas.onpointermove = (event) => {
    // Keyboard focus can scroll the image under a stationary mouse in WebKit.
    if (
      keyboardCursor &&
      event.type === 'pointermove' &&
      event.pointerType === 'mouse' &&
      !event.movementX &&
      !event.movementY
    )
      return
    keyboardCursor = false
    const rect = canvas.getBoundingClientRect()
    inspect(
      Math.floor(((event.clientX - rect.left) * canvas.width) / rect.width) + left,
      Math.floor(((event.clientY - rect.top) * canvas.height) / rect.height) + top,
    )
  }
  canvas.onkeydown = (event) => {
    const step = event.shiftKey ? 8 : 1
    if (event.key === 'ArrowLeft') inspect(x - step, y)
    else if (event.key === 'ArrowRight') inspect(x + step, y)
    else if (event.key === 'ArrowUp') inspect(x, y - step)
    else if (event.key === 'ArrowDown') inspect(x, y + step)
    else return
    keyboardCursor = true
    event.preventDefault()
  }
  open('image76')
}
