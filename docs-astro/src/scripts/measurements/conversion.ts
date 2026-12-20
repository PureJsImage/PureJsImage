import { isDedicatedWorkerMessage } from '../worker-message.ts'
import {
  chunkLimit,
  dendritesBytes,
  dendritesCompressed,
  dendritesFile,
  folderPayloadLimit,
  memoryPayloadLimit,
  type StackPhase,
  type StackReply,
  type StackRequest,
  type StackSelection,
  type StackView,
} from './conversion-model.ts'
import { drawPlane, lengthUnit } from './conversion-preview.ts'

function control<T extends HTMLElement>(name: string, type: { new (): T }): T {
  const el = document.getElementById(`stack-${name}`)
  if (!(el instanceof type)) throw new Error(`Missing conversion control ${name}.`)
  return el
}

const text = (key: string, value: string) => {
  control(key, HTMLElement).textContent = value
}
const number = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 8 })
const position = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 5 })
const integer = new Intl.NumberFormat('en-US')
const bytes = (n: number) => `${integer.format(n)} B`
const phases: StackPhase[] = ['identify', 'write', 'verify']
type Example = 'leica' | 'practice'
const initialExample = (): Example =>
  new URL(location.href).searchParams.get('sample') === 'practice' ? 'practice' : 'leica'

async function fetchExample(kind: Example, signal: AbortSignal) {
  const leica = kind === 'leica'
  const response = await fetch(leica ? dendritesFile : '/measurements/v1/channels.lif', { signal })
  if (!response.ok || !response.body) throw new Error('Missing example.')
  const data = new Uint8Array(leica ? dendritesCompressed : 2419)
  const reader = response.body.getReader()
  let length = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (length + value.length > data.length) {
      await reader.cancel()
      throw new Error('Oversized example.')
    }
    data.set(value, length)
    length += value.length
  }
  if (length !== data.length) throw new Error('Incomplete example.')
  return new File([data], leica ? 'dendrites.lif.gz' : 'channels.lif')
}

function progress(phase: StackPhase, completed: number, total: number) {
  const bar = control(phase, HTMLProgressElement)
  bar.max = total
  bar.value = completed
  text(`${phase}-count`, `${completed}/${total}`)
}

function showFields(view: StackView) {
  const container = control('fields', HTMLElement)
  const dropped = view.fields.filter((f) => f.disposition === 'dropped').length
  const sidecar = view.fields.filter((f) => f.disposition === 'sidecar-only').length
  const refused = view.fields.find((f) => f.disposition === 'unsupported')
  const decision = control('decision', HTMLElement)
  decision.toggleAttribute('data-ready', view.allowed)
  const effect = `${sidecar} sidecar-only, ${dropped} dropped`
  text('total', `${view.fields.length} fields · ${effect}`)
  decision.textContent = refused
    ? refused.field === 'fidelity'
      ? `Strict mode declined. ${effect}. Review metadata decisions below, then choose report mode to accept these changes.`
      : `Cannot convert this dataset. ${refused.reason}`
    : sidecar + dropped
      ? `Report mode accepts the changes. ${effect}. Keep the original LIF for the omitted metadata.`
      : 'All selected fields can be represented in the standard output.'
  container.replaceChildren()
  for (const field of view.fields) {
    const row = document.createElement('div')
    const name = document.createElement('dt')
    const value = document.createElement('dd')
    const disposition = document.createElement('strong')
    name.textContent = field.field
    disposition.textContent = field.disposition
    value.append(disposition, ' · ', field.reason)
    row.append(name, value)
    container.append(row)
  }
}

interface FolderPicker {
  showDirectoryPicker(options: { mode: 'readwrite' }): Promise<FileSystemDirectoryHandle>
}

function supportsFolders(host: Window): host is Window & FolderPicker {
  return (
    typeof FileSystemFileHandle !== 'undefined' &&
    typeof FileSystemFileHandle.prototype.createWritable === 'function' &&
    'showDirectoryPicker' in host &&
    typeof host.showDirectoryPicker === 'function'
  )
}

export function startStackConversion() {
  const open = control('open', HTMLButtonElement)
  const example = control('example', HTMLButtonElement)
  const dendrites = control('dendrites', HTMLButtonElement)
  const file = control('file', HTMLInputElement)
  const candidate = control('candidate', HTMLInputElement)
  const dataset = control('dataset', HTMLSelectElement)
  const channel = control('channel', HTMLSelectElement)
  const depth = control('depth', HTMLSelectElement)
  const height = control('height', HTMLInputElement)
  const width = control('width', HTMLInputElement)
  const strict = control('strict', HTMLInputElement)
  const report = control('report', HTMLInputElement)
  const folder = control('folder', HTMLInputElement)
  const run = control('run', HTMLButtonElement)
  const pause = control('pause', HTMLButtonElement)
  const resume = control('resume', HTMLButtonElement)
  const rebind = control('rebind', HTMLButtonElement)
  const discard = control('discard', HTMLButtonElement)
  const cancel = control('cancel', HTMLButtonElement)
  const download = control('download', HTMLAnchorElement)
  const status = control('status', HTMLElement)
  const canvas = control('preview', HTMLCanvasElement)
  const probe = control('probe', HTMLOutputElement)
  const marker = control('marker', HTMLElement)
  const settings = control('settings', HTMLFieldSetElement)
  const selectors = control('source-controls', HTMLFieldSetElement)
  const canPick = supportsFolders(window)
  control('folder-option', HTMLElement).hidden = !canPick

  let worker: Worker | undefined
  let view: StackView | undefined
  let busy = false
  let paused = false
  const samples = new Map<Example, File>()
  let sample: Example | undefined
  let cursor: { x: number; y: number } | undefined
  let fetching: AbortController | undefined
  let checking = false
  let pendingEdit = false

  function notify(message: string, state: 'info' | 'error' | 'complete' = 'info') {
    status.dataset.state = state
    status.textContent = message
  }

  function clearOutput() {
    if (download.hasAttribute('href')) URL.revokeObjectURL(download.href)
    download.removeAttribute('href')
    download.hidden = true
    text('costs-observed', '')
    for (const phase of phases) progress(phase, 0, view?.plan?.chunkCount ?? 1)
  }

  function clearCosts() {
    for (const key of ['chunks', 'payload', 'padding', 'reads']) text(key, '—')
    text('costs', '')
  }

  function controls() {
    const plan = pendingEdit ? undefined : view?.plan
    const large = folder.checked
    let reason = ''
    if (plan && plan.chunkCount > chunkLimit)
      reason = 'More than 4,090 chunks. Increase the tile size or use Node.js.'
    else if (plan && plan.paddedBytes > (large ? folderPayloadLimit : memoryPayloadLimit))
      reason =
        large || !canPick
          ? 'This output exceeds the lab limit. Use the Node.js writer for this stack.'
          : 'Choose folder output for more than 12 MiB of padded chunks.'
    const limit = large
      ? 'Folder limit of 512 MiB of chunks. Use a new, empty folder and keep exclusive access. An interruption can leave partial files.'
      : 'ZIP limit of 12 MiB of chunks in a 16 MiB memory store.'
    text('budget', reason || limit)
    selectors.disabled = settings.disabled = busy || paused || !view
    open.disabled = example.disabled = dendrites.disabled = busy || paused
    run.disabled = pause.disabled =
      busy || paused || !view?.allowed || pendingEdit || Boolean(reason)
    run.hidden = pause.hidden = busy || paused
    cancel.hidden = !busy
    cancel.disabled = false
    control('checkpoint', HTMLElement).hidden = busy || !paused
  }

  function paint() {
    const preview = view?.preview
    const plan = view?.plan
    if (!preview || !plan) return
    const range = drawPlane(canvas, preview, plan)
    text('min', range.min)
    text('max', range.max)
  }

  function moveTo(x: number, y: number) {
    const preview = view?.preview
    if (!preview || !(preview.values instanceof Uint8Array)) return
    const { width, height, values } = preview
    x = Math.max(0, Math.min(width - 1, x))
    y = Math.max(0, Math.min(height - 1, y))
    cursor = { x, y }
    const end = Math.min(width, x + 4)
    const row = values.subarray(y * width + x, y * width + end)
    marker.style.left = `${((x + 0.5) / width) * 100}%`
    marker.style.top = `${((y + 0.5) / height) * 100}%`
    probe.value = `x ${x}${row.length > 1 ? `–${end - 1}` : ''}, y ${y} · ${row.join(', ')}`
  }

  canvas.onclick = (event) => {
    const box = canvas.getBoundingClientRect()
    moveTo(
      Math.floor(((event.clientX - box.left) * canvas.width) / box.width),
      Math.floor(((event.clientY - box.top) * canvas.height) / box.height),
    )
  }
  canvas.onkeydown = (event) => {
    if (!cursor) return
    const { x, y } = cursor
    if (event.key === 'ArrowLeft') moveTo(x - 1, y)
    else if (event.key === 'ArrowRight') moveTo(x + 1, y)
    else if (event.key === 'ArrowUp') moveTo(x, y - 1)
    else if (event.key === 'ArrowDown') moveTo(x, y + 1)
    else if (event.key === 'Home')
      moveTo(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2))
    else return
    event.preventDefault()
  }

  function display(current: StackView) {
    const { plan, preview } = current
    dataset.replaceChildren(
      ...current.datasets.map(
        (item) =>
          new Option(
            item.id === item.name || sample === 'leica' ? item.id : `${item.id} · ${item.name}`,
            item.id,
          ),
      ),
    )
    dataset.value = current.dataset
    if (sample === 'leica')
      text('source', `${current.datasets[0]?.name} · Extract · ${bytes(dendritesBytes)}`)
    text('shape', current.shape)
    showFields(current)
    channel.disabled = depth.disabled = !plan
    width.disabled = height.disabled =
      !plan && !current.fields.some((field) => field.field === 'chunk count')
    control('figure', HTMLElement).hidden = control('z', HTMLElement).hidden = !plan
    if (!plan || !preview) {
      channel.replaceChildren()
      depth.replaceChildren()
      if (width.disabled) width.value = height.value = ''
      clearCosts()
      text(
        'costs',
        `At preflight, ${current.reads} logical reads since opening this LIF used ${bytes(current.bytes)}.`,
      )
      text('layout', 'No compatible output plan')
      text('grid-note', 'Choose a supported stack and tile size to preview it.')
      text('calibration', '')
      return
    }
    height.valueAsNumber = plan.chunks[2]
    width.valueAsNumber = plan.chunks[3]
    const [channels, planes, rows, cols] = plan.shape
    text('layout', `${plan.shape.join(' × ')} · ${plan.dtype} · uncompressed`)
    const z = plan.source.axes.find((a) => a.id === 'z')?.coordinates
    if (z?.type !== 'linear') throw new Error('Expected a calibrated Z axis.')
    const unit = lengthUnit(plan.spaceUnits[0])
    const micrometers = unit === 'm' && Math.abs(z.step) < 0.001
    const zValue = (value: number) =>
      micrometers ? `${position.format(value * 1e6)} µm` : `${number.format(value)} ${unit}`
    const channelAxis = plan.source.axes.find((a) => a.id === plan.channelAxis)
    channel.replaceChildren(
      ...plan.channels.map(
        (item, i) =>
          new Option(
            sample === 'leica' ? item.label.replace(/^Leica\//u, '') : item.label,
            String(i),
          ),
      ),
    )
    channel.value = String(current.channel)
    depth.replaceChildren(
      ...Array.from(
        { length: planes },
        (_, i) => new Option(`${i} · ${zValue(z.origin + i * z.step)}`, String(i)),
      ),
    )
    depth.value = String(current.depth)
    const out = plan.reverseZ ? planes - 1 - current.depth : current.depth
    text('z-before', `Plane ${current.depth} · ${zValue(z.origin + current.depth * z.step)}`)
    text('z-after', `Plane ${out} · ${zValue(plan.translation[1] + out * plan.scale[1])}`)
    text(
      'calibration',
      `Z origin ${number.format(z.origin)} → ${number.format(plan.translation[1])} ${unit}. Step ${number.format(z.step)} → ${number.format(plan.scale[1])} ${unit}. ${plan.reverseZ ? 'Planes reverse to preserve physical positions.' : 'Plane order is unchanged.'}`,
    )
    const valueUnit = channelAxis?.entries?.[current.channel]?.unit
    const native = preview.values instanceof Uint8Array
    const axes = native
      ? `Channel ${current.channel} · Z ${current.depth}`
      : `X (${lengthUnit(plan.spaceUnits[2])}) · Y (${lengthUnit(plan.spaceUnits[1])})`
    const name = plan.channels[current.channel]?.label
    text('values', `${axes} · ${name} · ${valueUnit ? `Values in ${valueUnit}` : 'Raw samples'}`)
    const crop = preview.width < cols || preview.height < rows ? 'Top-left crop' : 'Full plane'
    marker.hidden = probe.hidden = !native
    if (native) {
      control('figure', HTMLElement).style.setProperty(
        '--ratio',
        String(preview.width / preview.height),
      )
      canvas.tabIndex = 0
      if (!cursor) moveTo(Math.floor(preview.width / 2), Math.floor(preview.height / 2))
      else moveTo(cursor.x, cursor.y)
      text(
        'grid-note',
        'Tap or use the arrow keys to read up to four samples starting at the ring. Home returns to the center. Square-root contrast affects only the preview.',
      )
    } else {
      canvas.removeAttribute('tabindex')
      text(
        'grid-note',
        `${crop} · ${preview.width} × ${preview.height} samples. Colors scale to this plane. Blank pixels have no finite value.`,
      )
    }
    paint()
    const raw =
      channels * planes * rows * cols * (plan.chunkBytes / (plan.chunks[2] * plan.chunks[3]))
    text('chunks', number.format(plan.chunkCount))
    text('payload', bytes(plan.paddedBytes))
    text('padding', bytes(plan.paddedBytes - raw))
    text('reads', number.format(2 * plan.chunkCount))
    text(
      'costs',
      `A fresh conversion reads ${bytes(raw)} of samples twice across ${2 * plan.chunkCount} source tiles. It checks ${plan.chunkCount} stored chunks. Each tile uses ${bytes(plan.chunkBytes)}. The digest table uses ${bytes(plan.digestTableBytes)}. Payload includes padding and excludes metadata. At preflight, ${current.reads} logical reads since opening this LIF used ${bytes(current.bytes)}.`,
    )
  }

  function finished(reply: Extract<StackReply, { status: 'finished' }>) {
    const output = reply.archive ? 'ZIP ready.' : 'Saved in your folder.'
    const compared =
      view?.plan && reply.matches < view.plan.shape.reduce((a, b) => a * b, 1)
        ? `${integer.format(reply.matches)} reopened samples matched the preview at channel ${view.channel}, Z ${view.depth}.`
        : `${reply.matches} reopened samples matched.`
    notify(
      `${reply.verified} chunks verified. ${compared} ${bytes(reply.bytes)} of Zarr data. ${output}`,
      'complete',
    )
    text(
      'costs-observed',
      `This attempt wrote ${reply.written} chunks and reused ${reply.reused}. The writer read ${reply.sourceTiles} source tiles in ${reply.sourceReads} LIF reads (${bytes(reply.sourceBytes)}). Identification read ${bytes(reply.identifyBytes)} and writing read ${bytes(reply.sourceBytes - reply.identifyBytes)}. The comparison read another ${bytes(reply.comparisonBytes)} from the LIF. Total since opening this input including earlier work and previews was ${bytes(reply.totalBytesRead)}. Conversion and reopening took ${number.format(Math.round(reply.elapsed * 10) / 10)} ms.`,
    )
    if (reply.archive) {
      download.href = URL.createObjectURL(new Blob([reply.archive], { type: 'application/zip' }))
      download.hidden = false
    }
  }

  function receive(reply: StackReply) {
    if (reply.status === 'progress') {
      progress(reply.phase, reply.completed, reply.total)
      return
    }
    busy = false
    paused = reply.status === 'stopped' && reply.checkpoint
    if (reply.status === 'inspected') {
      if (view?.dataset !== reply.view.dataset) cursor = undefined
      view = reply.view
      pendingEdit = false
      display(view)
      clearOutput()
      notify('')
    } else if (reply.status === 'finished') finished(reply)
    else {
      if (checking && !view) {
        if (sample) samples.delete(sample)
        text('source', sample ? 'No file open. Select the example again to retry.' : 'No file open')
      }
      if (checking && view) {
        pendingEdit = false
        strict.checked = !view.report
        report.checked = view.report
        display(view)
      }
      const details =
        reply.checkpoint && !reply.message.startsWith('Paused')
          ? ' The checkpoint is still available. Resume with the original file.'
          : ''
      notify(reply.message + details, reply.message.startsWith('Paused') ? 'info' : 'error')
    }
    checking = false
    controls()
  }

  function send(request: StackRequest) {
    if (!worker) return
    busy = true
    checking =
      request.action === 'inspect' ||
      request.action === 'open' ||
      request.action === 'open-dendrites'
    controls()
    try {
      worker.postMessage(request)
    } catch {
      receive({
        status: 'stopped',
        checkpoint: paused,
        message: 'This browser cannot share the folder with the worker. Use ZIP output.',
      })
    }
  }

  function reset(kind?: Example) {
    worker?.terminate()
    worker = undefined
    sample = kind
    const url = new URL(location.href)
    if (kind) url.searchParams.set('sample', kind)
    else url.searchParams.delete('sample')
    history.replaceState(history.state, '', url)
    view = undefined
    pendingEdit = false
    clearOutput()
    strict.checked = true
    folder.checked = false
    channel.replaceChildren()
    dataset.replaceChildren()
    depth.replaceChildren()
    height.value = width.value = ''
    control('fields', HTMLElement).replaceChildren()
    control('figure', HTMLElement).hidden = control('z', HTMLElement).hidden = true
    for (const key of ['layout', 'shape', 'decision', 'total', 'grid-note', 'calibration'])
      text(key, '')
    clearCosts()
    dendrites.setAttribute('aria-pressed', String(kind === 'leica'))
    example.setAttribute('aria-pressed', String(kind === 'practice'))
    control('credit', HTMLElement).hidden = kind !== 'leica'
    download.download = kind === 'leica' ? 'dendrites.zarr.zip' : 'scan.zarr.zip'
  }

  function showFile(input: File) {
    const handle = new Worker(new URL('./conversion-worker.ts', import.meta.url), {
      type: 'module',
    })
    worker = handle
    handle.onmessage = (event: MessageEvent<StackReply>) => {
      if (worker === handle && isDedicatedWorkerMessage(event)) receive(event.data)
    }
    handle.onerror = () => {
      if (worker !== handle) return
      handle.terminate()
      worker = undefined
      view = undefined
      receive({
        status: 'stopped',
        checkpoint: false,
        message: 'The conversion worker stopped. Reopen the example or a compatible LIF.',
      })
    }
    const real = sample === 'leica'
    text(
      'source',
      real
        ? 'Opening the single-series extract…'
        : `${sample ? 'Synthetic example' : 'Local LIF'} · ${bytes(input.size)}`,
    )
    notify('Inspecting the LIF header…')
    send({ action: real ? 'open-dendrites' : 'open', file: input })
  }

  async function loadExample(kind: Example) {
    reset(kind)
    notify('')
    let input = samples.get(kind)
    if (!input) {
      busy = true
      controls()
      text('source', kind === 'leica' ? 'Loading dendrites · 1.53 MB…' : 'Loading practice data…')
      const controller = new AbortController()
      fetching = controller
      try {
        input = await fetchExample(kind, controller.signal)
        controller.signal.throwIfAborted()
        samples.set(kind, input)
      } catch {
        if (fetching !== controller) return
        busy = false
        const cancelled = controller.signal.aborted
        text(
          'source',
          cancelled ? 'Loading cancelled.' : 'Download failed. Select the example again to retry.',
        )
        notify(
          cancelled
            ? 'Loading cancelled. Choose an example or a local LIF.'
            : 'Cannot open the example. Select it again to retry, or choose a local LIF.',
          cancelled ? 'info' : 'error',
        )
        controls()
        return
      } finally {
        if (fetching === controller) fetching = undefined
      }
    }
    showFile(input)
  }

  function selection(reset = false): StackSelection {
    return {
      dataset: dataset.value,
      channel: reset ? 0 : Number(channel.value),
      depth: reset ? 0 : Number(depth.value),
      conversion: {
        fidelity: report.checked ? 'report' : 'strict',
        ...(!reset && width.value && height.value
          ? {
              tileWidth: width.valueAsNumber,
              tileHeight: height.valueAsNumber,
            }
          : {}),
      },
    }
  }

  function inspect(reset = false) {
    if (busy || paused) return
    pendingEdit = true
    clearOutput()
    if (reset) strict.checked = true
    if (!reset && !width.disabled && (!width.validity.valid || !height.validity.valid)) {
      notify('Choose integer tile edges from 1 to 1,024 pixels.', 'error')
      controls()
      return
    }
    notify('Checking the selection…')
    send({ action: 'inspect', selection: selection(reset) })
  }

  async function start(stopAfterOne: boolean) {
    if (busy || paused || pendingEdit || !view?.allowed) return
    let destination: FileSystemDirectoryHandle | undefined
    if (folder.checked && supportsFolders(window)) {
      try {
        destination = await window.showDirectoryPicker({ mode: 'readwrite' })
      } catch {
        notify('No folder selected. Choose an empty folder or use ZIP output.')
        return
      }
    }
    clearOutput()
    notify('Identifying, writing and verifying the stack…')
    send({
      action: 'start',
      selection: selection(),
      pause: stopAfterOne,
      ...(destination ? { folder: destination } : {}),
    })
  }

  function continueRun(replacement?: File) {
    clearOutput()
    notify('Rechecking the source, checkpoint and plan…')
    send({ action: 'resume', ...(replacement ? { file: replacement } : {}) })
  }

  dataset.onchange = () => inspect(true)
  for (const element of [channel, depth, report, strict]) element.onchange = () => inspect()
  for (const field of [height, width]) {
    field.oninput = () => {
      pendingEdit = true
      clearOutput()
      clearCosts()
      controls()
      notify(
        field.validity.valid
          ? 'Press Enter or leave the field to update costs.'
          : 'Choose integer tile edges from 1 to 1,024 pixels.',
        field.validity.valid ? 'info' : 'error',
      )
    }
    field.onblur = () => {
      if (pendingEdit) inspect()
    }
    field.onkeydown = (event) => {
      if (event.key === 'Enter') field.blur()
    }
  }
  folder.onchange = () => {
    clearOutput()
    if (!pendingEdit) notify('')
    controls()
  }
  run.onclick = () => void start(false)
  pause.onclick = () => void start(true)
  cancel.onclick = () => {
    cancel.disabled = true
    if (fetching) fetching.abort()
    else worker?.postMessage({ action: 'cancel' })
  }
  resume.onclick = () => continueRun()
  rebind.onclick = () => candidate.click()
  candidate.onchange = () => {
    const input = candidate.files?.item(0)
    if (input) continueRun(input)
    candidate.value = ''
  }
  discard.onclick = () => {
    worker?.postMessage({ action: 'discard' })
    clearOutput()
    paused = false
    notify('Checkpoint discarded. Any partial files in a folder remain there.')
    controls()
  }
  open.onclick = () => file.click()
  file.onchange = () => {
    const input = file.files?.item(0)
    if (input) {
      reset()
      showFile(input)
    }
    file.value = ''
  }
  example.onclick = () => void loadExample('practice')
  dendrites.onclick = () => void loadExample('leica')
  const resize = new ResizeObserver(paint)
  resize.observe(canvas)
  window.addEventListener('pagehide', () => {
    resize.disconnect()
    fetching?.abort()
    fetching = undefined
    worker?.terminate()
    clearOutput()
  })
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return
    paused = false
    resize.observe(canvas)
    void loadExample(initialExample())
  })
  void loadExample(initialExample())
}
