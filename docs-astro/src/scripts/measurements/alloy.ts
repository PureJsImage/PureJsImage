import {
  type Box,
  type Detector,
  openAlloy,
  openEdax,
  spectrumIn,
  sum,
  windowMap,
} from './alloy-data.ts'

function element(key: string) {
  const item = document.getElementById(`alloy-${key}`)
  if (!item) throw new Error(`Missing alloy control ${key}`)
  return item
}
function input(key: string) {
  const field = element(key)
  if (!(field instanceof HTMLInputElement)) throw new Error('Expected an input')
  return field
}
const number = (n: number) => n.toLocaleString('en-US')
const set = (key: string, text: string) => {
  element(key).textContent = text
}
const clamp = (n: number, max: number, min = 0) => Math.max(min, Math.min(max, n))

function draw(canvas: HTMLCanvasElement, map: Detector, start: number, stop: number) {
  const values = windowMap(map, start, stop)
  let max = 0
  for (const n of values) max = Math.max(max, n)
  set('max', `${number(max)} counts per pixel`)
  canvas.width = map.width
  canvas.height = map.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This view needs a 2D canvas.')
  const image = context.createImageData(map.width, map.height)
  for (let i = 0; i < values.length; i++) {
    const t = (2 * (values[i] ?? 0)) / Math.max(1, max)
    image.data[4 * i] = t < 1 ? 21 * (1 - t) : 255 * (t - 1)
    image.data[4 * i + 1] = t < 1 ? 27 + 113 * t : 140 + 89 * (t - 1)
    image.data[4 * i + 2] = t < 1 ? 70 + 82 * t : 152 - 4 * (t - 1)
    image.data[4 * i + 3] = 255
  }
  context.putImageData(image, 0, 0)
  set('total', `${number(sum(values))} counts`)
}

function display(canvas: HTMLCanvasElement, map: Detector, signal: AbortSignal) {
  const { width, height, bins, origin, step, stored } = map
  const energy = (i: number) => Number((origin + i * step).toFixed(6))
  const options = { signal }
  const sides = ['A', 'B'] as const
  type Side = (typeof sides)[number]
  let active: Side = 'A'
  const size = Math.min(8, width, height)
  const y = Math.floor((height - size) / 2),
    x = Math.min(size, Math.floor((width - size) / 4))
  const boxes = {
    A: { x, y, width: size, height: size },
    B: { x: width - size - x, y, width: size, height: size },
  }
  const spectra = { A: spectrumIn(map, boxes.A), B: spectrumIn(map, boxes.B) }
  const whole = spectrumIn(map, { x: 0, y: 0, width, height })
  const area = stored ? 'Full map' : 'Crop'
  element('view').style.maxWidth = `${(width / height) * 500}px`
  set('bounds', `X ${map.x}–${map.x + width - 1} · Y ${map.y}–${map.y + height - 1}`)
  set('grid-size', `${number(width * height)} pixels`)
  set('total-area', area)
  set('check', `${area} across all ${number(bins)} bins has ${number(sum(whole))} counts.`)
  if (stored) {
    let matches = 0
    for (let i = 0; i < bins; i++) if (stored[i] === whole[i]) matches++
    set(
      'aggregate',
      `The separate SPC has ${number(sum(stored))} counts across ${number(stored.length)} bins. ${number(matches)} of ${number(bins)} map bins match the stored count after summing all detector pixels. Check that both files belong to the same acquisition.`,
    )
  } else {
    set(
      'aggregate',
      'The original SPC records a separate spectrum for the whole 256 × 200 scan. This crop uses its energy scale only. Open the original pair here to compare every bin.',
    )
  }

  const first = input('start'),
    end = input('stop'),
    probe = input('bin')
  first.max = probe.max = String(bins - 1)
  end.max = String(bins)
  const presets = element('presets').querySelectorAll('button')
  for (const button of presets) {
    button.hidden =
      !!button.dataset.stop && (origin !== 0 || step !== 0.01 || Number(button.dataset.stop) > bins)
  }
  element('hint').hidden = !!stored
  let start = stored ? 0 : 207,
    stop = stored ? bins : 228
  const chartX = (bin: number) => (bin * 600) / bins
  const axis = element('axis')
  axis.replaceChildren()
  const ticks = Math.min(5, bins)
  for (let i = 0; i < ticks; i++) {
    const at = Math.round((i * (bins - 1)) / Math.max(1, ticks - 1))
    const label = document.createElement('span')
    label.textContent = `${energy(at)} keV`
    axis.append(label)
  }

  function inspect() {
    const i = probe.valueAsNumber
    const valid = probe.validity.valid
    const mark = element('mark')
    mark.setAttribute('visibility', valid ? 'visible' : 'hidden')
    if (!valid) {
      set('values', 'Choose a valid bin.')
      return
    }
    const position = String(chartX(i + 0.5))
    mark.setAttribute('x1', position)
    mark.setAttribute('x2', position)
    set(
      'values',
      `${energy(i)} keV · A ${number(spectra.A[i] ?? 0)} · B ${number(spectra.B[i] ?? 0)} · ${area} ${number(whole[i] ?? 0)}`,
    )
  }
  probe.addEventListener('input', inspect, options)
  const plot = element('plot')
  plot.addEventListener(
    'pointerdown',
    (event) => {
      const r = plot.getBoundingClientRect()
      probe.valueAsNumber = clamp(Math.floor(((event.clientX - r.left) * bins) / r.width), bins - 1)
      inspect()
    },
    options,
  )
  function compare() {
    let peak = 0
    for (const side of sides) {
      const box = boxes[side]
      for (const value of spectra[side]) peak = Math.max(peak, value)
      set(`sum-${side}`, `${number(sum(spectra[side], start, stop))} counts`)
      const pixels = box.width * box.height
      set(`size-${side}`, `${number(pixels)} ${pixels === 1 ? 'pixel' : 'pixels'}`)
      set(`at-${side}`, `(${map.x + box.x}, ${map.y + box.y}) · ${box.width} × ${box.height}`)
    }
    set('peak', `Scale 0–${number(peak)}`)
    for (const side of sides) {
      let path = bins === 1 ? 'M300,129' : ''
      for (let i = 0; i < bins; i++) {
        const y = 129 - (127 * (spectra[side][i] ?? 0)) / Math.max(1, peak)
        path += `${path ? 'L' : 'M'}${chartX(i + 0.5).toFixed(2)},${y.toFixed(2)}`
      }
      element(`line-${side}`).setAttribute('d', path)
    }
    inspect()
  }
  function applyWindow(from: number, to: number) {
    first.setCustomValidity('')
    start = first.valueAsNumber = from
    stop = end.valueAsNumber = to
    probe.valueAsNumber = Math.floor((start + stop - 1) / 2)
    for (const button of presets) {
      const current =
        Number(button.dataset.start) === start && Number(button.dataset.stop ?? bins) === stop
      button.setAttribute('aria-pressed', String(current))
    }
    set('inclusion', `Bins [${start}, ${stop}) · [${energy(start)}, ${energy(stop)}) keV`)
    const band = element('band')
    band.setAttribute('x', String(chartX(start)))
    band.setAttribute('width', String(Math.max(1, chartX(stop - start))))
    draw(canvas, map, start, stop)
    compare()
  }
  for (const button of presets)
    button.addEventListener(
      'click',
      () => applyWindow(Number(button.dataset.start), Number(button.dataset.stop ?? bins)),
      options,
    )
  element('window').addEventListener('input', () => first.setCustomValidity(''), options)
  element('window').addEventListener(
    'submit',
    (event) => {
      event.preventDefault()
      if (first.valueAsNumber >= end.valueAsNumber) {
        first.setCustomValidity('The first bin must come before the stop bin.')
        first.reportValidity()
        return
      }
      applyWindow(first.valueAsNumber, end.valueAsNumber)
    },
    options,
  )

  function markBox(side: Side, box: Box) {
    const overlay = element(`box-${side}`)
    overlay.style.left = `${(100 * box.x) / width}%`
    overlay.style.top = `${(100 * box.y) / height}%`
    overlay.style.width = `${(100 * box.width) / width}%`
    overlay.style.height = `${(100 * box.height) / height}%`
    overlay.classList.toggle('low', box.y / height < 0.15)
    overlay.classList.toggle('right', box.x / width > 0.85)
  }
  function select(side: Side) {
    active = side
    const box = boxes[side]
    for (const key of sides) {
      element(`select-${key}`).setAttribute('aria-pressed', String(key === active))
      element(`box-${key}`).style.zIndex = key === active ? '1' : '0'
    }
    set('active', active)
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      const control = input(key)
      const offset = key === 'x' || key === 'y' ? map[key] : 0
      const extent = key === 'x' || key === 'width' ? width : height
      control.min = String(key === 'x' || key === 'y' ? offset : 1)
      control.max = String(Number(control.min) + extent - 1)
      control.valueAsNumber = box[key] + offset
      control.setCustomValidity('')
    }
  }
  function change(box: Box) {
    boxes[active] = box
    spectra[active] = spectrumIn(map, box)
    markBox(active, box)
    select(active)
    compare()
  }
  element('region').addEventListener('input', () => input('width').setCustomValidity(''), options)
  element('region').addEventListener(
    'submit',
    (event) => {
      event.preventDefault()
      const box = {
        x: input('x').valueAsNumber - map.x,
        y: input('y').valueAsNumber - map.y,
        width: input('width').valueAsNumber,
        height: input('height').valueAsNumber,
      }
      if (box.x + box.width > width || box.y + box.height > height) {
        input('width').setCustomValidity(
          'Keep the entire rectangle inside the displayed detector pixels.',
        )
        input('width').reportValidity()
        return
      }
      change(box)
    },
    options,
  )
  for (const side of sides) {
    element(`select-${side}`).addEventListener('click', () => select(side), options)
    markBox(side, boxes[side])
  }
  select('A')
  applyWindow(start, stop)

  function position(event: PointerEvent) {
    const r = canvas.getBoundingClientRect()
    const x = Math.floor(((event.clientX - r.left) * width) / r.width)
    const y = Math.floor(((event.clientY - r.top) * height) / r.height)
    return { x: clamp(x, width - 1), y: clamp(y, height - 1) }
  }
  let drag: ReturnType<typeof position> | undefined
  function rectangle(event: PointerEvent) {
    const { x, y } = position(event)
    const a = drag ?? { x, y }
    return {
      x: Math.min(a.x, x),
      y: Math.min(a.y, y),
      width: Math.abs(a.x - x) + 1,
      height: Math.abs(a.y - y) + 1,
    }
  }
  canvas.addEventListener(
    'pointerdown',
    (event) => {
      if (!event.isPrimary || event.button !== 0) return
      canvas.setPointerCapture(event.pointerId)
      drag = position(event)
      markBox(active, rectangle(event))
    },
    options,
  )
  canvas.addEventListener(
    'pointermove',
    (event) => {
      if (drag && canvas.hasPointerCapture(event.pointerId)) markBox(active, rectangle(event))
    },
    options,
  )
  canvas.addEventListener(
    'pointerup',
    (event) => {
      if (drag && canvas.hasPointerCapture(event.pointerId)) {
        change(rectangle(event))
        drag = undefined
      }
    },
    options,
  )
  canvas.addEventListener(
    'lostpointercapture',
    () => {
      drag = undefined
      markBox(active, boxes[active])
    },
    options,
  )
  canvas.addEventListener(
    'keydown',
    (event) => {
      const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
      const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
      if (!dx && !dy) return
      event.preventDefault()
      const b = boxes[active]
      if (event.shiftKey)
        change({
          ...b,
          width: clamp(b.width + dx, width - b.x, 1),
          height: clamp(b.height + dy, height - b.y, 1),
        })
      else
        change({ ...b, x: clamp(b.x + dx, width - b.width), y: clamp(b.y + dy, height - b.height) })
    },
    options,
  )
}

export function startAlloy() {
  const mapCanvas = element('map')
  if (!(mapCanvas instanceof HTMLCanvasElement)) throw new Error('Expected the detector map')
  const canvas = mapCanvas
  const files = input('files')
  const panel = element('panel')
  const retry = element('retry')
  const cancel = element('cancel')
  let controller: AbortController | undefined
  let selection: readonly File[] | undefined
  async function open(selected?: readonly File[]) {
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    selection = selected
    panel.hidden = retry.hidden = true
    element('local').hidden = !selected
    element('credit').hidden = !!selected
    set('title', selected ? 'Compare two detector regions' : 'Which side of the alloy is brighter?')
    set('reset', selected ? 'Return to alloy' : 'Reset')
    cancel.hidden = false
    set('status', selected ? 'Reading local detector spectra…' : 'Opening the alloy crop…')
    try {
      const map = selected ? await openEdax(selected, signal) : await openAlloy(signal)
      if (signal.aborted) return
      display(canvas, map, signal)
      set('status', '')
      panel.hidden = false
    } catch (error) {
      if (signal.aborted) return
      set('status', error instanceof Error ? error.message : 'Could not read this map.')
      retry.hidden = false
    } finally {
      if (!signal.aborted) cancel.hidden = true
    }
  }
  element('open').addEventListener('click', () => files.click())
  files.addEventListener('change', () => {
    if (files.files?.length) void open(Array.from(files.files))
    files.value = ''
  })
  const section = document.getElementById('alloy')
  section?.addEventListener('dragover', (event) => event.preventDefault())
  section?.addEventListener('drop', (event) => {
    event.preventDefault()
    if (event.dataTransfer?.files.length) void open(Array.from(event.dataTransfer.files))
  })
  cancel.addEventListener('click', () => {
    controller?.abort()
    cancel.hidden = true
    retry.hidden = false
    set('status', 'Loading cancelled.')
  })
  retry.addEventListener('click', () => void open(selection))
  element('reset').addEventListener('click', () => void open())
  void open()
}
