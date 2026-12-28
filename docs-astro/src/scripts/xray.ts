import type {
  EvidenceLogicalReadEvent,
  EvidencePhysicalTransferEvent,
  ExecutionEvidenceReport,
} from '../../../src/evidence.ts'
import type { XrayInput, XrayRequest, XrayResponse } from './xray-types.ts'

const required = <T extends HTMLElement>(id: string, type: { new (): T }): T => {
  const value = document.getElementById(id)
  if (!(value instanceof type)) throw new Error(`Missing #${id}`)
  return value
}

const file = required('xray-file', HTMLInputElement)
const url = required('xray-url', HTMLInputElement)
const openUrl = required('xray-open-url', HTMLButtonElement)
const sample = required('xray-sample', HTMLButtonElement)
const cancel = required('xray-cancel', HTMLButtonElement)
const status = required('xray-status', HTMLElement)
const summary = required('xray-summary', HTMLElement)
const coverage = required('xray-coverage', HTMLElement)
const plan = required('xray-plan', HTMLElement)
const events = required('xray-events', HTMLElement)
const memory = required('xray-memory', HTMLElement)
const io = required('xray-io', HTMLElement)
const measurement = required('xray-measurement', HTMLElement)
const dependencySelect = required('xray-dependency-select', HTMLSelectElement)
const dependency = required('xray-dependency', HTMLElement)
const download = required('xray-download', HTMLButtonElement)
const region = required('xray-region', HTMLElement)
let worker: Worker | undefined
let report: ExecutionEvidenceReport | undefined
const liveEvents: NonNullable<ExecutionEvidenceReport['events']>[number][] = []

const bytes = (value: number): string =>
  value < 1_024 ? `${value} B` : `${(value / 1_024).toFixed(1)} KiB`

let current = 0
let loading: AbortController | undefined

/** Start the next inspection. What still arrives for an older one is ignored. */
const begin = (message: string): number => {
  loading?.abort()
  worker?.terminate()
  worker = undefined
  region.hidden = true
  download.disabled = true
  report = undefined
  status.textContent = message
  summary.textContent = ''
  plan.textContent = ''
  events.textContent = ''
  memory.textContent = ''
  io.textContent = ''
  measurement.textContent = ''
  dependencySelect.replaceChildren(new Option('No dependency events'))
  dependencySelect.disabled = true
  dependency.textContent = 'No block or tile dependency was recorded.'
  coverage.style.width = '0'
  coverage.title = ''
  liveEvents.length = 0
  cancel.disabled = false
  current += 1
  return current
}

const send = (input: XrayInput): void => {
  const requestId = begin('Inspecting structure and planning output in the browser worker…')
  try {
    worker = new Worker(new URL('./xray-worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = receive
    worker.onerror = () => {
      if (current === requestId) showError('The worker could not inspect the file. Try again.')
    }
    worker.postMessage({ ...input, requestId } satisfies XrayRequest)
  } catch {
    showError('Could not start the worker. Try again.')
  }
}

const showError = (message: string): void => {
  status.textContent = message
  cancel.disabled = true
}

file.addEventListener('change', () => {
  const selected = file.files?.[0]
  // Without this, choosing the same file again after the sample or an error does nothing.
  file.value = ''
  if (selected !== undefined) send({ type: 'open-local', file: selected })
})

sample.addEventListener('click', async () => {
  const requestId = begin('Loading the sample…')
  loading = new AbortController()
  try {
    const response = await fetch('/assets/ome-zarr-open-graph.png', { signal: loading.signal })
    if (!response.ok) throw new Error(`Safe sample returned HTTP ${response.status}`)
    const blob = await response.blob()
    if (requestId === current)
      send({
        type: 'open-local',
        file: new File([blob], 'safe-sample.png', { type: 'image/png' }),
      })
  } catch (cause) {
    if (requestId === current) showError(cause instanceof Error ? cause.message : String(cause))
  }
})

openUrl.addEventListener('click', () => {
  try {
    const parsed = new URL(url.value)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error()
    const omeZarr = /(?:\.zarr\/?|\/zarr\.json|\/\.zgroup|\/\.zattrs)$/iu.test(parsed.pathname)
    send({ type: omeZarr ? 'open-ome-zarr' : 'open-remote', url: parsed.href })
  } catch {
    status.textContent = 'Enter an HTTP or HTTPS URL. The server must allow CORS and byte ranges.'
  }
})

required('xray-tiles', HTMLButtonElement).onclick = () => send({ type: 'open-tiles' })
cancel.addEventListener('click', () => {
  begin('Inspection cancelled. Choose a source to try again.')
  cancel.disabled = true
  sample.focus()
})
window.addEventListener('pagehide', () => {
  if (!cancel.disabled) {
    begin('Choose a source to inspect again.')
    cancel.disabled = true
  }
  worker?.terminate()
})

function receive(event: MessageEvent<XrayResponse>) {
  const message = event.data
  if (message.requestId !== current) return
  if (message.type === 'event') {
    liveEvents.push(message.event)
    if (liveEvents.length > 100) liveEvents.shift()
    events.textContent = JSON.stringify(liveEvents, null, 2)
    return
  }
  if (message.type === 'error') {
    showError(message.message)
    return
  }
  report = message.report
  download.disabled = false
  cancel.disabled = true
  status.textContent = `${message.metadata.format.toUpperCase()} ${message.metadata.width} × ${message.metadata.height}. ${message.decodedPreviewTile ? 'One bounded preview tile was decoded.' : 'Structural inspection completed without decoding pixels.'}`
  if (message.region) {
    const number = (value: number) => value.toLocaleString('en-US')
    const { count, sum, maximum } = message.region
    const total = `Fetched ${number(report.physicalTransfers.transferBytes)} of ${number(message.source.size)} bytes.`
    status.textContent = `Read 64 × 64 pixels from a tiled TIFF. ${total}`
    required('xray-total', HTMLElement).textContent =
      `The ${report.physicalTransfers.requestCount} response bodies include ${number(report.physicalTransfers.transferBytes - report.physicalTransfers.uniqueBytes)} repeated bytes.`
    required('xray-values', HTMLElement).textContent =
      `At (2020, 2020) the square crosses four tiles. Its ${number(count)} 16-bit values sum to ${number(sum)}. The largest is ${number(maximum)}.`
    required('xray-ranges', HTMLElement).textContent = (report.events ?? [])
      .flatMap((item) =>
        item.type === 'physical-transfer'
          ? [`bytes=${item.start}-${item.end - 1}  (${number(item.transferredBytes)} bytes)`]
          : [],
      )
      .join('\n')
    region.hidden = false
  }
  summary.textContent = `${message.source.kind} source · ${bytes(message.source.size)} · ${message.report.logicalReads.count} logical reads · ${message.report.physicalTransfers.requestCount} physical transfers`
  const fraction =
    message.source.size === 0
      ? 0
      : message.report.physicalTransfers.uniqueBytes / message.source.size
  coverage.style.width = `${Math.min(100, fraction * 100)}%`
  coverage.title = `${bytes(message.report.physicalTransfers.uniqueBytes)} unique physical source bytes`
  plan.textContent = JSON.stringify(message.plan, null, 2)
  events.textContent = JSON.stringify(message.report.events ?? [], null, 2)
  memory.textContent = `${bytes(message.report.managedMemory.peakLiveBytes)} peak PureJsImage-managed bytes · ${message.report.managedMemory.stillLiveLeases} live leases at finalization`
  if (message.region && !message.report.managedMemory.peakLiveBytes)
    memory.textContent = 'No managed allocations were recorded for this read.'
  io.textContent = `${message.report.logicalReads.count} logical reads · ${message.report.physicalTransfers.requestCount} physical transfers · ${message.report.physicalTransfers.cacheHits} cache hits · ${message.report.physicalTransfers.cacheMisses} cache misses · ${(message.report.events ?? []).filter((item) => item.type === 'cancellation').length} cancellations`
  measurement.textContent = `Logical unique coverage: ${message.report.logicalReads.uniqueBytesMeasurement}. Physical unique coverage: ${message.report.physicalTransfers.availability === 'unavailable' ? 'unavailable' : message.report.physicalTransfers.uniqueBytesMeasurement}. Working-memory classes in the plan are estimated.`
  const dependencies = message.report.dependencies
  if (dependencies.length > 0) {
    dependencySelect.replaceChildren(
      ...dependencies.map((item, index) => new Option(item.outputId, String(index))),
    )
    dependencySelect.disabled = false
    const explainDependency = (selectedIndex: number): void => {
      const selected = dependencies[selectedIndex]
      if (selected === undefined) {
        dependency.textContent = 'No dependency selected.'
        return
      }
      const selectedIds = new Set(selected.inputIds)
      const pending = [...selected.inputIds]
      while (pending.length > 0) {
        const inputId = pending.pop()
        if (inputId === undefined) break
        const upstream = dependencies.find((item) => item.outputId === inputId)
        if (upstream === undefined) continue
        for (const id of upstream.inputIds) {
          if (selectedIds.has(id)) continue
          selectedIds.add(id)
          pending.push(id)
        }
      }
      const logicalReads = (message.report.events ?? []).filter(
        (item): item is EvidenceLogicalReadEvent =>
          item.type === 'logical-read' && selectedIds.has(`logical-read:${item.id}`),
      )
      const physicalIds = new Set(logicalReads.flatMap((item) => item.physicalTransferIds ?? []))
      const physicalTransfers = (message.report.events ?? []).filter(
        (item): item is EvidencePhysicalTransferEvent =>
          item.type === 'physical-transfer' && physicalIds.has(`physical-transfer:${item.id}`),
      )
      const selectedBytes = physicalTransfers.reduce(
        (total, item) => total + Math.max(0, item.end - item.start),
        0,
      )
      const selectedFraction = message.source.size === 0 ? 0 : selectedBytes / message.source.size
      coverage.style.width = `${Math.min(100, selectedFraction * 100)}%`
      coverage.title = `${bytes(selectedBytes)} physical source bytes for ${selected.outputId}`
      dependency.textContent = JSON.stringify(
        { dependency: selected, logicalReads, physicalTransfers },
        null,
        2,
      )
    }
    explainDependency(0)
    dependencySelect.onchange = () => {
      explainDependency(Number(dependencySelect.value))
    }
  }
}

download.disabled = true
download.addEventListener('click', () => {
  if (report === undefined) return
  const link = document.createElement('a')
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
  )
  link.download = 'purejsimage-evidence.json'
  link.click()
  URL.revokeObjectURL(link.href)
})
