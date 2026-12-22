import type { InspectedDataset, PointResult } from 'purejsimage/inspect'
import { heightMap, planeIndex, type Settings, type View } from './model.ts'

export function el(id: string) {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing inspector control ${id}`)
  return element
}

export function control<T extends HTMLElement>(id: string, type: { new (): T }): T {
  const element = el(id)
  if (!(element instanceof type)) throw new Error(`Unexpected inspector control ${id}`)
  return element
}

export const input = (id: string) => control(id, HTMLInputElement)
export const text = (id: string, value: string) => {
  el(id).textContent = value
}
export const show = (id: string, visible: boolean) => {
  el(id).hidden = !visible
}
const integer = new Intl.NumberFormat('en-US')
export const bytes = (n: number) => `${integer.format(n)} B`
export const dimensions = (w: number, h: number) => `${w} × ${h}`
const precise = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 7, useGrouping: false })
const shown = (n: number) =>
  Math.abs(n) > 0 && Math.abs(n) < 0.0001 ? n.toExponential(4) : precise.format(n)
const labels: Record<string, string> = {
  z: 'Z plane',
  c: 'Channel',
  channel: 'Channel',
  t: 'Time',
  frame: 'Frame',
  shift: 'Raman shift',
  mz: 'm/z index',
}
const pin = (i: number) => (i === 0 ? 'pin-a' : 'pin-b')

function numeric(id: string, value: number, n: number, label: string) {
  const field = document.createElement('input')
  field.type = 'number'
  field.id = id
  field.min = '0'
  field.max = String(n - 1)
  field.required = true
  field.value = String(value)
  field.setAttribute('aria-label', label)
  return field
}

function sample(point: PointResult, height: boolean) {
  if (!point.valid) return 'No data'
  const value = point.value
  if (height && typeof value === 'number') return `${(value * 1e9).toFixed(2)} nm`
  return `${typeof value === 'number' ? shown(value) : value}${point.unit ? ` ${point.unit}` : ''}`
}

function field(dataset: InspectedDataset) {
  const [x, y] = [dataset.axes[planeIndex(dataset, 0)], dataset.axes[planeIndex(dataset, 1)]]
  if (
    !x ||
    !y ||
    x.coordinates.type !== 'linear' ||
    y.coordinates.type !== 'linear' ||
    !x.unit ||
    x.unit !== y.unit ||
    ![x, y].every((a) => a.calibration?.length && !a.calibration.includes('format-default'))
  )
    return
  const k = x.unit === 'm' && Math.abs(x.coordinates.step * x.length) < 0.001 ? 1e6 : 1
  return `${shown(Math.abs(x.coordinates.step * x.length) * k)} × ${shown(Math.abs(y.coordinates.step * y.length) * k)} ${k === 1 ? x.unit : 'µm'} field`
}

function extent(dataset: InspectedDataset, settings: Settings, axis: string) {
  const i =
    axis === 'x' || axis === 'y'
      ? planeIndex(dataset, axis === 'x' ? 0 : 1)
      : dataset.axes.findIndex((a) => a.id.toLowerCase() === axis.toLowerCase())
  const level = dataset.levels?.find((l) => l.level === settings.level)
  return level?.lengths[i] ?? dataset.axes[i]?.length ?? 1
}

/** Number fields and sliders change before the selection is committed on change. */
export function hasEdits(view: View) {
  const settings = view.settings
  if (!settings) return false
  if (view.inspection.image && input('edge').valueAsNumber !== settings.edge) return true
  if (settings.frame !== undefined && input('index-frame').valueAsNumber !== settings.frame)
    return true
  for (const [axis, n] of Object.entries(settings.at))
    if (input(`index-${axis}`).valueAsNumber !== n) return true
  return settings.points.some(
    (p, i) =>
      input(`point-${i}-x`).valueAsNumber !== p.x || input(`point-${i}-y`).valueAsNumber !== p.y,
  )
}

export function controls(change: (settings: Settings) => void) {
  let draft: Settings | undefined
  let chosen = 0
  let grid = { width: 1, height: 1 }
  let flipY = false
  function choose(index: number) {
    chosen = index
    for (const [i, node] of el('point-inputs').querySelectorAll('button').entries()) {
      node.setAttribute('aria-pressed', String(i === chosen))
      el(pin(i)).classList.toggle('chosen', i === chosen)
    }
  }
  function update() {
    if (!draft) return
    for (const field of el('workbench').querySelectorAll('input[type="number"]'))
      if (
        field instanceof HTMLInputElement &&
        !field.closest('[hidden]') &&
        !field.reportValidity()
      )
        return
    change(draft)
  }
  const edge = input('edge')
  const range = input('edge-range')
  range.oninput = () => {
    edge.value = range.value
  }
  range.onchange = () => edge.dispatchEvent(new Event('change'))
  edge.onchange = () => {
    if (!draft || !edge.reportValidity()) return
    draft.edge = edge.valueAsNumber
    range.value = edge.value
    update()
  }
  const format = control('file-type', HTMLSelectElement)
  format.onchange = () => {
    if (!draft) return
    draft.format = format.value === 'jpeg' ? 'jpeg' : 'png'
    update()
  }
  const palette = control('palette', HTMLSelectElement)
  palette.onchange = () => {
    if (!draft) return
    const value = palette.value
    if (value === 'magma' || value === 'viridis' || value === 'grayscale' || value === 'inferno') {
      draft.palette = value
      update()
    }
  }
  const box = el('image-box')
  box.onclick = (event) => {
    const point = draft?.points[chosen]
    if (!point) return
    const rect = box.getBoundingClientRect()
    point.x = Math.min(
      grid.width - 1,
      Math.max(0, Math.floor(((event.clientX - rect.left) * grid.width) / rect.width)),
    )
    const row = Math.min(
      grid.height - 1,
      Math.max(0, Math.floor(((event.clientY - rect.top) * grid.height) / rect.height)),
    )
    point.y = flipY ? grid.height - 1 - row : row
    input(`point-${chosen}-x`).value = String(point.x)
    input(`point-${chosen}-y`).value = String(point.y)
    if (draft?.points.length === 2) choose(1 - chosen)
    update()
  }

  function build(view: View, settings: Settings, dataset: InspectedDataset) {
    draft = structuredClone(settings)
    const state = draft
    const image = view.inspection.image
    grid = { width: extent(dataset, state, 'x'), height: extent(dataset, state, 'y') }
    show('photo-panel', !!image)
    show('colors', !!state.palette)
    show('measure', state.points.length > 0)
    text(
      'settings-title',
      image
        ? state.frame === undefined
          ? 'Thumbnail'
          : 'Frame preview'
        : heightMap(view)
          ? 'Surface height'
          : 'Display plane',
    )
    text(
      'context',
      image
        ? `${image.hasAlpha ? 'Alpha channel' : 'Opaque'} · ${image.orientation && image.orientation !== 1 ? 'Orientation applied' : 'Original aspect ratio'}`
        : [
            field(dataset),
            dataset.id === 'thermal' ? 'Detector counts' : '',
            dataset.sampleType,
            dataset.channels
              ? `${dataset.channels} ${view.inspection.reader?.id === 'purejsimage/envi' ? 'bands' : 'channels'}`
              : '',
          ]
            .filter(Boolean)
            .join(' · '),
    )
    range.value = edge.value = String(state.edge)
    format.value = state.format
    if (state.palette) palette.value = state.palette
    const axes = el('axes')
    axes.replaceChildren()
    if (dataset.levels?.length) {
      const label = document.createElement('label')
      label.className = 'row'
      label.textContent = 'Resolution'
      const select = document.createElement('select')
      select.id = 'level'
      for (const l of dataset.levels) {
        const w = extent(dataset, { ...state, level: l.level }, 'x')
        const h = extent(dataset, { ...state, level: l.level }, 'y')
        select.add(new Option(`${l.level} · ${dimensions(w, h)}`, String(l.level)))
      }
      select.value = String(state.level ?? 0)
      select.onchange = () => {
        state.level = Number(select.value)
        state.points = state.points.map((p) => ({
          x: Math.min(p.x, extent(dataset, state, 'x') - 1),
          y: Math.min(p.y, extent(dataset, state, 'y') - 1),
        }))
        for (const key of Object.keys(state.at))
          state.at[key] = Math.min(state.at[key] ?? 0, extent(dataset, state, key) - 1)
        update()
      }
      label.append(select)
      axes.append(label)
    }
    const indices = state.frame === undefined ? state.at : { frame: state.frame }
    for (const [axis, value] of Object.entries(indices)) {
      const n = state.frame === undefined ? extent(dataset, state, axis) : (dataset.frames ?? 1)
      const name =
        view.inspection.reader?.id === 'purejsimage/envi' && axis === 'channel'
          ? 'Band'
          : (labels[axis] ?? axis)
      const label = document.createElement('label')
      label.className = 'row'
      label.textContent = `${name} · 0–${n - 1}`
      const index = numeric(`index-${axis}`, value, n, name)
      const slider = document.createElement('input')
      slider.type = 'range'
      slider.min = '0'
      slider.max = String(n - 1)
      slider.value = String(value)
      slider.setAttribute('aria-label', `Slide to a ${name.toLowerCase()}`)
      slider.oninput = () => {
        index.value = slider.value
      }
      slider.onchange = () => index.dispatchEvent(new Event('change'))
      index.onchange = () => {
        if (!index.reportValidity()) return
        slider.value = index.value
        if (state.frame !== undefined) state.frame = index.valueAsNumber
        else state.at[axis] = index.valueAsNumber
        update()
      }
      const coordinate = document.createElement('small')
      coordinate.id = `coordinate-${axis}`
      label.append(index)
      axes.append(label, slider, coordinate)
    }
    box.classList.toggle('pick', state.points.length > 0)
    const inputs = el('point-inputs')
    inputs.replaceChildren()
    text('measurement-label', state.points.length > 1 ? 'Native heights' : 'Native value')
    text(
      'point-hint',
      state.points.length > 1
        ? 'Choose A or B, then tap the image or enter X and Y. Colors only affect the preview.'
        : 'Tap the image or enter X and Y. The value comes from the original plane.',
    )
    for (const [i, p] of state.points.entries()) {
      const row = document.createElement('div')
      const key = i ? 'B' : 'A'
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = key
      button.setAttribute('aria-label', `Place point ${key}`)
      button.onclick = () => choose(i)
      row.append(button)
      for (const axis of ['x', 'y'] as const) {
        const title = axis.toUpperCase()
        const label = document.createElement('label')
        label.textContent = title
        const value = numeric(
          `point-${i}-${axis}`,
          p[axis],
          axis === 'x' ? grid.width : grid.height,
          `Point ${key} ${title}`,
        )
        value.onchange = () => {
          if (!value.reportValidity()) return
          p[axis] = value.valueAsNumber
          update()
        }
        label.append(value)
        row.append(label)
      }
      const reading = document.createElement('output')
      reading.id = `native-${i}`
      row.append(reading)
      inputs.append(row)
    }
    choose(0)
  }

  function paint(view: View, newItem: boolean) {
    const { settings, dataset, preview, points, inspection } = view
    if (!settings || !dataset) {
      draft = undefined
      return
    }
    if (
      newItem ||
      !draft ||
      settings.level !== draft.level ||
      grid.width !== extent(dataset, settings, 'x') ||
      grid.height !== extent(dataset, settings, 'y')
    )
      build(view, settings, dataset)
    show('output', !!preview)
    if (!preview) return
    const display = preview.display
    // Points count rows in file order. A map can show its last row at the top.
    flipY = display !== undefined && display.method !== 'image' && display.flipY === true
    if (display && (display.method === 'percentile' || display.method === 'explicit')) {
      el('ramp').dataset.palette = display.palette
      const k = heightMap(view) ? 1e9 : 1
      const unit = k === 1 ? display.unit : 'nm'
      const tick = (n: number) => `${shown(n * k)}${unit ? ` ${unit}` : ''}`
      text('low', tick(display.min))
      text('high', tick(display.max))
    }
    for (const index of preview.selection?.fixed ?? []) {
      const label = document.getElementById(`coordinate-${index.axis}`)
      if (!label) continue
      label.textContent =
        index.coordinate === undefined
          ? ''
          : index.unit
            ? `Coordinate ${shown(index.coordinate)} ${index.unit}`
            : inspection.reader?.id === 'purejsimage/envi'
              ? `Wavelength ${shown(index.coordinate)} · unit absent from header`
              : ''
    }
    text(
      'photo-hint',
      inspection.image?.hasAlpha && settings.format === 'jpeg'
        ? 'Transparent areas use white in JPEG.'
        : 'Fits inside this size without enlarging the image.',
    )
    for (let i = 0; i < 2; i++) {
      const point = points[i]
      show(pin(i), !!point)
      if (!point) continue
      const [x, y] = point.position
      const marker = el(pin(i))
      marker.style.left = `${(100 * (x.index + 0.5)) / grid.width}%`
      const row = flipY ? grid.height - 1 - y.index : y.index
      marker.style.top = `${(100 * (row + 0.5)) / grid.height}%`
      text(`native-${i}`, sample(point, heightMap(view)))
      el(`native-${i}`).title = `${point.value} ${point.unit ?? ''}`
    }
    const [a, b] = points
    text('difference', '')
    show('difference', !!b)
    if (a && b) {
      const delta =
        a.valid && b.valid && typeof a.value === 'number' && typeof b.value === 'number'
          ? (a.value - b.value) * 1e9
          : undefined
      text(
        'difference',
        delta === undefined
          ? 'A − B unavailable'
          : `A − B   ${delta > 0 ? '+' : ''}${delta.toFixed(2)} nm`,
      )
    }
  }
  return paint
}
