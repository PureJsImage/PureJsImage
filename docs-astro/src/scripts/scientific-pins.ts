import type { Sample } from './scientific-samples.ts'
import { imageBox, imagePoint } from './scientific-spectra.ts'
import type { Pin, ScientificOpenedMetadata, ScientificWorkerResponse } from './scientific-types.ts'

type Slot = 0 | 1
type Pair = [Pin, Pin]
const defaults: Partial<Record<Sample, Pair>> = {
  hela: [
    [144, 81],
    [81, 144],
  ],
  apple: [
    [51, 19],
    [42, 54],
  ],
  eagle: [
    [423, 88],
    [280, 231],
  ],
}

export function pixelPins(
  canvas: HTMLCanvasElement,
  band: HTMLInputElement,
  read: (pins: Pair, token: number) => void,
) {
  const element = (id: string) => {
    const node = document.getElementById(`pin-${id}`)
    if (!node) throw new Error(`Missing pin control ${id}`)
    return node
  }
  const chart = element('traces')
  const scale = element('scale')
  const plot = chart.querySelector('canvas')
  const panel = element('panel')
  const summary = element('summary')
  const displayPanel = chart.nextElementSibling
  if (!displayPanel) throw new Error('Missing display panel')
  const narrow = matchMedia('(max-width: 900px)')
  const placeChart = () => (narrow.matches ? summary : displayPanel).before(chart)
  if (narrow.matches) placeChart()
  narrow.addEventListener('change', placeChart)
  const difference = element('difference')
  const buttons = [element('a'), element('b')] as const
  const values = [element('value-a'), element('value-b')] as const
  const positions = [element('pos-a'), element('pos-b')] as const
  const markers = [element('mark-a'), element('mark-b')] as const
  let pins: Pair = [
    [0, 0],
    [0, 0],
  ]
  let active: Slot = 0
  let token = 0
  let height = false
  let unit = ''
  let parent: Pin = [0, 0]
  const format = (n: number) => {
    if (!Number.isFinite(n)) return 'missing'
    return height ? `${(n * 1e9).toFixed(2)} nm` : String(Number(n.toPrecision(8))) + unit
  }
  const position = () => {
    const stage = canvas.parentElement?.getBoundingClientRect()
    if (!stage || panel.hidden) return
    const box = imageBox(canvas)
    for (const i of [0, 1] as const) {
      const [x, y] = pins[i]
      const marker = markers[i]
      marker.style.left = `${box.x - stage.x + (x + 0.5) * box.scale}px`
      marker.style.top = `${box.y - stage.y + (y + 0.5) * box.scale}px`
      marker.hidden = false
    }
  }
  const select = (slot: Slot) => {
    active = slot
    for (const i of [0, 1] as const) buttons[i].setAttribute('aria-pressed', String(i === slot))
  }
  const pending = () => {
    token++
    if (panel.hidden) return
    panel.setAttribute('aria-busy', 'true')
    chart.setAttribute('aria-busy', 'true')
    for (const i of [0, 1] as const) {
      values[i].textContent = '…'
      values[i].removeAttribute('title')
    }
    difference.textContent = '…'
  }
  const refresh = () => {
    position()
    for (const i of [0, 1] as const) {
      const [x, y] = pins[i]
      positions[i].textContent = `(${x + parent[0]}, ${y + parent[1]})`
    }
    pending()
    read(pins, token)
  }
  const hide = () => {
    token++
    panel.hidden = markers[0].hidden = markers[1].hidden = true
    summary.textContent = ''
    chart.hidden = true
    canvas.classList.remove('probe')
  }
  const receive = (reply: Extract<ScientificWorkerResponse, { type: 'pins' }>) => {
    if (reply.token !== token || panel.hidden) return
    panel.removeAttribute('aria-busy')
    chart.removeAttribute('aria-busy')
    if (typeof reply.values === 'string') {
      chart.hidden = true
      difference.textContent = reply.values
      for (const field of values) field.textContent = 'Unavailable'
      return
    }
    for (const i of [0, 1] as const) {
      values[i].textContent = format(reply.values[i])
      values[i].title = String(reply.values[i]) + unit
    }
    difference.textContent = format(reply.values[0] - reply.values[1])
    if (!reply.traces || !plot) return
    const context = plot.getContext('2d')
    if (!context) return
    chart.hidden = false
    const [a, b] = reply.traces
    const low = Math.min(0, ...a, ...b)
    const high = Math.max(...a, ...b)
    scale.textContent = `signal ${Number(low.toPrecision(4))} to ${Number(high.toPrecision(4))}`
    const x = (i: number) => 5 + (i * (plot.width - 10)) / (a.length - 1)
    const y = (v: number) => 8 + ((high - v) * (plot.height - 16)) / (high - low || 1)
    context.clearRect(0, 0, plot.width, plot.height)
    context.fillStyle = '#8991ab'
    context.fillRect(x(band.valueAsNumber) - 2, 0, 4, plot.height)
    for (const i of [0, 1] as const) {
      context.beginPath()
      context.lineWidth = 5
      context.strokeStyle = i === 0 ? '#7744dc' : '#b53718'
      context.setLineDash(i ? [12, 7] : [])
      for (const [index, value] of reply.traces[i].entries()) context.lineTo(x(index), y(value))
      context.stroke()
    }
  }
  for (const i of [0, 1] as const) {
    const button = buttons[i]
    button.addEventListener('click', () => select(i))
    button.addEventListener('keydown', (event) => {
      if (panel.hidden) return
      const [x, y] = pins[i]
      const step = event.shiftKey ? 10 : 1
      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
      const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
      if (!dx && !dy) return
      event.preventDefault()
      select(i)
      pins[i] = [
        Math.min(canvas.width - 1, Math.max(0, x + dx)),
        Math.min(canvas.height - 1, Math.max(0, y + dy)),
      ]
      refresh()
    })
  }
  canvas.addEventListener('click', (event) => {
    if (panel.hidden) return
    const point = imagePoint(canvas, event, false)
    if (!point) return
    pins[active] = point
    select(active === 0 ? 1 : 0)
    refresh()
  })
  new ResizeObserver(position).observe(canvas)
  return {
    hide,
    pending,
    receive,
    reset(metadata: ScientificOpenedMetadata, sample?: Sample) {
      select(0)
      const pair = sample && defaults[sample]
      const y = Math.floor(metadata.height / 2)
      pins = pair
        ? [pair[0], pair[1]]
        : [
            [Math.floor(metadata.width / 3), y],
            [Math.floor((metadata.width * 2) / 3), y],
          ]
      height = metadata.mode === 'surface' && metadata.valueUnit === 'm'
      unit = metadata.valueUnit ? ` ${metadata.valueUnit}` : ''
      parent = sample === 'eagle' ? [448, 640] : [0, 0]
    },
    show(reply: Extract<ScientificWorkerResponse, { type: 'rendered' }>) {
      if (!reply.probeRange) return hide()
      const [low, high] = reply.probeRange
      const span =
        height && reply.heightRange
          ? `Full span ${format(reply.heightRange[1] - reply.heightRange[0])} · `
          : ''
      summary.textContent = `${span}Display ${format(low)} to ${format(high)}`
      panel.hidden = false
      canvas.classList.add('probe')
      refresh()
    },
  }
}
