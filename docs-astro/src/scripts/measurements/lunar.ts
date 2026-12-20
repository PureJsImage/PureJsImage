import { isDedicatedWorkerMessage } from '../worker-message.ts'
import type { LunarData } from './lunar-data.ts'
import { count } from './spectral-readout.ts'

function element(id: string) {
  const el = document.getElementById(`lunar-${id}`)
  if (!el) throw new Error(`Missing lunar control ${id}`)
  return el
}

function drawImage(data: LunarData, sample: boolean) {
  const canvas = element('image')
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Missing image canvas.')
  canvas.width = data.width
  canvas.height = data.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This view requires a 2D canvas.')
  const image = context.createImageData(data.width, data.height)
  let low = Infinity,
    high = -Infinity
  for (const v of data.pixels) {
    low = Math.min(low, v)
    high = Math.max(high, v)
  }
  const scale = 255 / (high - low || 1)
  for (let i = 0; i < data.pixels.length; i++) {
    const v = ((data.pixels[i] ?? 0) - low) * scale
    image.data[4 * i] = v
    image.data[4 * i + 1] = v
    image.data[4 * i + 2] = v
    image.data[4 * i + 3] = 255
  }
  context.putImageData(image, 0, 0)
  const description = sample ? 'Merrillite · HAADF-STEM' : 'Microscope image/0'
  canvas.setAttribute(
    'aria-label',
    sample ? 'A diagonal band of speckles across a lunar grain' : description,
  )
  element('caption').textContent =
    `${description} · ${data.width} × ${data.height} · Linear grayscale ${count(low)}–${count(high)}`
}

function drawSpectrum({ counts, origin, step }: LunarData) {
  const slider = element('start')
  if (!(slider instanceof HTMLInputElement)) throw new Error('Missing spectrum slider.')
  let max = 0,
    total = 0
  for (const value of counts) {
    total += value
    max = Math.max(value, max)
  }
  const n = counts.length
  const width = n > 20 ? 20 : 1
  const first = n >= 430 ? 410 : 0
  const x = (i: number) => (1000 * i) / n
  let path = 'M0 200'
  for (let i = 0; i < n; i++)
    path += ` L${x(i + 0.5)} ${200 - (200 * (counts[i] ?? 0)) / (max || 1)}`
  document.getElementById('lunar-trace')?.setAttribute('d', `${path} L1000 200`)
  element('max').textContent = `Peak ${count(max)} counts`
  element('total').textContent = `${count(total)} counts · ${count(n)} channels`
  element('last').textContent = String(n - 1)
  element('label').textContent =
    n === 1
      ? 'This spectrum has only one channel.'
      : `Slide the ${width}-channel window or tap the plot to compare counts.`
  slider.hidden = element('restore').hidden = n === 1
  slider.max = String(n - width)
  const show = (start: number) => {
    const end = start + width
    const selection = counts.subarray(start, end)
    let sum = 0
    for (const value of selection) sum += value
    const bounds = width === 1 ? `Channel ${start}` : `Channels ${start}–${end - 1}`
    let energy = ''
    if (origin !== undefined && step !== undefined) {
      const a = (origin + step * start).toFixed(4)
      const b = (origin + step * (end - 1)).toFixed(4)
      energy = width === 1 ? ` · ${a} keV` : ` · ${a} to ${b} keV`
    }
    const result = `${count(sum)} counts · ${bounds}${energy}`
    slider.value = String(start)
    slider.setAttribute('aria-valuetext', result)
    element('sum').textContent = result
    element('list').textContent = `${selection.join(' + ')} = ${count(sum)}`
    element('values').hidden = width === 1
    document.getElementById('lunar-window')?.setAttribute('x', String(x(start)))
    document.getElementById('lunar-window')?.setAttribute('width', String(x(width)))
  }
  element('values').removeAttribute('open')
  slider.oninput = () => show(slider.valueAsNumber)
  element('restore').onclick = () => show(first)
  const chart = element('chart')
  chart.onclick = (event) => {
    const { left, width: pixels } = chart.getBoundingClientRect()
    show(
      Math.max(
        0,
        Math.min(
          n - width,
          Math.floor(((event.clientX - left) * n) / pixels) - Math.floor(width / 2),
        ),
      ),
    )
  }
  show(first)
}

export function startLunarSpectrum() {
  const file = element('file')
  if (!(file instanceof HTMLInputElement)) return
  const stop = element('cancel'),
    retry = element('retry')
  const plots = element('plots'),
    notice = element('notice')
  const status = element('status'),
    reset = element('reset')
  let worker: Worker | undefined
  function end(message?: string) {
    worker?.terminate()
    worker = undefined
    stop.hidden = true
    retry.hidden = !message
    notice.hidden = !message
    status.textContent = message ?? ''
  }
  function open(local: File | null) {
    worker?.terminate()
    plots.hidden = true
    notice.hidden = false
    retry.hidden = true
    stop.hidden = false
    reset.hidden = !local
    element('credit').hidden = Boolean(local)
    element('title').textContent = local
      ? 'Local BCF · Stored spectrum'
      : 'Apollo 17 · Lunar soil 79221'
    status.textContent = local ? 'Reading your local BCF…' : 'Opening the image and spectrum…'
    retry.onclick = () => open(local)
    try {
      const handle = new Worker(new URL('./lunar-worker.ts', import.meta.url), { type: 'module' })
      worker = handle
      handle.onmessage = (event: MessageEvent<LunarData | { error: string }>) => {
        if (!isDedicatedWorkerMessage(event) || handle !== worker) return
        const data = event.data
        if ('error' in data)
          return end(local ? `Could not inspect this BCF. ${data.error}` : data.error)
        try {
          drawImage(data, !local)
          drawSpectrum(data)
          element('note').textContent = local
            ? data.mapAvailable
              ? 'This is the stored total. To measure individual pixels, open this BCF in the map below.'
              : 'This file has no supported complete spatial map. The stored total has no pixel locations.'
            : 'Every row of this scan omits some positions. The stored spectrum gives a total for the scan. It cannot tell you how many counts came from one spot.'
          plots.hidden = false
          end()
        } catch {
          end('Could not draw this acquisition. Try the Apollo sample or the practice map.')
        }
      }
      handle.onerror = () => {
        if (worker === handle) end('Could not start the reader. Retry or use the practice map.')
      }
      handle.postMessage(local)
    } catch {
      end('Could not start the reader. Retry or use the practice map.')
    }
  }
  function cancel() {
    if (worker) end('Stopped before the sample was ready.')
  }
  stop.onclick = cancel
  reset.onclick = () => {
    const url = new URL(location.href)
    url.searchParams.set('sample', 'lunar')
    if (url.hash === '#workbench' || url.hash === '#practice') url.hash = ''
    history.replaceState(history.state, '', url)
    open(null)
  }
  element('pick').onclick = () => file.click()
  file.onchange = () => {
    const selected = file.files?.[0]
    file.value = ''
    if (selected) open(selected)
  }
  window.addEventListener('pagehide', cancel)
  if (
    location.hash === '#workbench' ||
    new URL(location.href).searchParams.get('sample') === 'practice'
  ) {
    notice.hidden = true
    reset.hidden = false
  } else open(null)
}
