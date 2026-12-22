import {
  InspectionError,
  type InspectionSession,
  type Inventory,
  type InventoryEntry,
  openInspection,
  type PointResult,
  type PreviewResult,
  preview,
  scan,
  selectInput,
  thumbnailSelection,
} from 'purejsimage/inspect'
import { request } from './command.ts'
import {
  display,
  heightMap,
  type Item,
  type LocalFile,
  pageSize,
  planeIndex,
  type Reply,
  type Sample,
  type Settings,
  selection,
  type View,
} from './model.ts'
import { examples, sourceFor } from './samples.ts'

let files: LocalFile[] = []
let sample: Sample | 'local' = 'local'
let listing: Inventory | undefined
let active: Item | undefined
let previous: View | undefined
let opened: InspectionSession | undefined
let run: AbortController | undefined
let pending = Promise.resolve()
type Send = (reply: Reply) => void

function resolve(primary: string) {
  // The example has a friendly label, but JPEG detection gets only bytes.
  const first = files[0]
  if (sample === 'photo' && first && primary === first.name) return { input: first.input.slice() }
  return selectInput(files, primary)
}

function reason(error: unknown) {
  if (error instanceof InspectionError)
    return error.inspection.message ?? 'Check the selected files.'
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === 'LIMIT_EXCEEDED') {
      const detail = error instanceof Error ? error.message : ''
      if (detail.startsWith('Measurement execution')) {
        const key = detail.includes('read count') ? 'maxExecutionReads' : 'maxExecutionBytes'
        return `The reader exceeded ${key}. Use a smaller source or raise ${key} in the JavaScript limits option.`
      }
      if (/maxDecodedBytes|maxPixels|maxWorkingBytes/u.test(detail))
        return 'The full image exceeds the preview memory limit. Use a smaller source or raise the working and decoded byte limits in JavaScript.'
      if (detail.includes('--region'))
        return 'This reader supports smaller selections. Try a --region in the CLI or a coarser level.'
      return 'The reader reached its size or work limit. Check the format limits or use a smaller source.'
    }
    if (error.code === 'UNSUPPORTED_OPERATION')
      return 'There is no supported preview for this selection. Check the dataset and axes.'
    if (error.code === 'INVALID_INPUT')
      return 'Check the file, its companions and the selected indices.'
  }
  return 'Could not open this selection. Check access and try again.'
}

function blob(bytes: Uint8Array, type: string) {
  return new Blob([Uint8Array.from(bytes)], { type })
}

async function gallery(page: number, signal: AbortSignal, send: Send) {
  const inventory = listing
  if (!inventory || (page * pageSize >= inventory.entries.length && page !== 0)) throw new Error()
  await opened?.close()
  opened = undefined
  active = undefined
  previous = undefined
  const entries = inventory.entries.slice(page * pageSize, (page + 1) * pageSize)
  send({
    type: 'list',
    page,
    entries,
    summary: inventory.summary,
    skipped: inventory.skipped.slice(0, 12),
    inventory: new Blob([`${JSON.stringify(inventory)}\n`], { type: 'application/json' }),
    demo: sample === 'collection',
  })
  for (const entry of entries) {
    signal.throwIfAborted()
    const settings = thumbnailSelection(entry, 160)
    if (!settings) {
      send({
        type: 'thumb',
        primary: entry.primary,
        issue: entry.message ?? 'Choose a dataset or inspect its axes.',
      })
      continue
    }
    const { input, ...options } = resolve(entry.primary)
    try {
      const output = await preview(input, { ...options, ...settings, signal })
      const plane = output.selection?.fixed.map((p) => `${p.axis} ${p.index}`).join(' · ')
      send({
        type: 'thumb',
        primary: entry.primary,
        blob: blob(output.bytes, output.mimeType),
        ...(plane ? { plane } : {}),
      })
    } catch (error) {
      signal.throwIfAborted()
      send({ type: 'thumb', primary: entry.primary, issue: reason(error) })
    }
  }
}

function initial(item: Item): Settings | undefined {
  const { dataset, inspection, source } = item
  if (!dataset?.width || !dataset.height || !dataset.operations.includes('preview')) return
  const edge = inspection.image ? 480 : 512
  const defaults = thumbnailSelection({ ...inspection, datasets: [dataset], datasetCount: 1 }, edge)
  if (!defaults) return
  const level = 'level' in defaults ? defaults.level : undefined
  const lengths = dataset.levels?.find((l) => l.level === level)?.lengths
  const width = lengths?.[planeIndex(dataset, 0)] ?? dataset.width
  const height = lengths?.[planeIndex(dataset, 1)] ?? dataset.height
  const at: Record<string, number> = 'at' in defaults && defaults.at ? defaults.at : {}
  const points = []
  if (dataset.operations.includes('point')) {
    if (source === 'hela') points.push({ x: 144, y: 81 }, { x: 81, y: 144 })
    else if (source === 'apple') {
      if (!item.inCollection) at.channel = 78
      points.push({ x: 8, y: 12 })
    } else {
      points.push({ x: Math.floor(width / 2), y: Math.floor(height / 2) })
      if (heightMap(item)) points.push({ x: Math.floor(width / 4), y: Math.floor(height / 4) })
    }
  }
  return {
    edge,
    format: inspection.image && !inspection.image.hasAlpha ? 'jpeg' : 'png',
    at,
    points,
    ...(!inspection.image && dataset.components?.length === 1 ? { palette: 'grayscale' } : {}),
    ...(level === undefined ? {} : { level }),
    ...('frame' in defaults && defaults.frame !== undefined ? { frame: defaults.frame } : {}),
  }
}

function parameters(item: Item, settings: Settings) {
  return { ...selection(item, settings), ...display(settings) }
}

async function render(item: Item, settings: Settings, signal: AbortSignal): Promise<View> {
  const session = opened
  if (!session) throw new Error()
  const native = { ...selection(item, settings), signal }
  const points: PointResult[] = []
  const view: View = { ...item, settings, points }
  try {
    const last = previous
    let metadata: Omit<PreviewResult, 'bytes'>
    let image: Blob
    if (
      last?.preview &&
      last.blob &&
      last.settings &&
      JSON.stringify(parameters(item, last.settings)) === JSON.stringify(parameters(item, settings))
    ) {
      metadata = last.preview
      image = last.blob
    } else {
      const { bytes, ...output } = await session.preview({ ...native, ...display(settings) })
      image = blob(bytes, output.mimeType)
      metadata = output
    }
    for (const pixel of settings.points) {
      signal.throwIfAborted()
      points.push(await session.readPoint({ ...native, ...pixel }))
    }
    return { ...view, blob: image, preview: metadata }
  } catch (error) {
    signal.throwIfAborted()
    return { ...view, points: [], notice: reason(error) }
  }
}

async function open(
  primary: string,
  datasetIndex: number | undefined,
  signal: AbortSignal,
  send: Send,
) {
  let inspection = active?.primary === primary ? opened?.inspection : undefined
  if (!inspection?.datasets.some((d) => d.index === (datasetIndex ?? 0))) {
    await opened?.close()
    opened = undefined
    const { input, ...options } = resolve(primary)
    try {
      opened = await openInspection(input, {
        ...options,
        signal,
        ...(datasetIndex === undefined ? {} : { dataset: datasetIndex }),
      })
      inspection = opened.inspection
    } catch (error) {
      if (!(error instanceof InspectionError)) throw error
      inspection = error.inspection
    }
  }
  signal.throwIfAborted()
  const entry = listing?.entries.find((e) => e.primary === primary)
  const mains = inspection.datasets.filter(({ role }) => role === 'main')
  const index =
    datasetIndex ??
    (inspection.datasetCount === 1
      ? 0
      : inspection.nextDataset === undefined && mains.length === 1
        ? mains[0]?.index
        : undefined)
  const dataset = inspection.datasets.find((d) => d.index === index)
  const item: Item = {
    primary,
    inspection,
    source: sourceFor(sample, primary),
    inCollection: !!listing && listing.summary.groups > 1,
    members: entry?.members.length ?? 1,
    size: entry?.members.reduce((n, m) => n + m.byteLength, 0) ?? inspection.byteLength,
    ...(dataset ? { dataset } : {}),
  }
  previous = undefined
  active = item
  const settings = initial(item)
  const view = settings ? await render(item, settings, signal) : { ...item, points: [] }
  signal.throwIfAborted()
  previous = view
  send({ type: 'view', view })
}

async function start(inputs: LocalFile[], signal: AbortSignal, send: Send) {
  files = inputs
  const first = files[0]
  if (!first) throw new Error()
  if (files.length === 1) return open(first.name, undefined, signal, send)
  listing = await scan(files, { signal })
  signal.throwIfAborted()
  const entry: InventoryEntry | undefined = listing.entries[0]
  if (listing.entries.length === 1 && entry && !listing.skipped.length)
    return open(entry.primary, undefined, signal, send)
  return gallery(0, signal, send)
}

export async function receive(value: unknown) {
  let task: ReturnType<typeof request>
  try {
    task = request(value)
  } catch {
    globalThis.postMessage({
      id: 0,
      type: 'failure',
      message: 'Select local files and use valid indices.',
    })
    return
  }
  // A reusable inspection owns one read meter. Let the aborted request unwind
  // before the next slider or point selection starts, skipping obsolete changes.
  run?.abort()
  const controller = new AbortController()
  run = controller
  pending = pending.then(async () => {
    if (controller.signal.aborted) return
    try {
      await processRequest(task, controller.signal)
    } finally {
      if (run === controller) run = undefined
    }
  })
  return pending
}

async function processRequest(task: ReturnType<typeof request>, signal: AbortSignal) {
  const { id, command } = task
  const send: Send = (reply) => {
    if (!signal.aborted) globalThis.postMessage({ id, ...reply })
  }
  try {
    switch (command.action) {
      case 'example':
        sample = command.sample
        await start(await examples(sample, signal), signal, send)
        return
      case 'files':
        await start(command.files, signal, send)
        return
      case 'browse':
        await gallery(command.page, signal, send)
        return
      case 'show':
        await open(command.primary, command.dataset, signal, send)
        return
      case 'change': {
        if (!active) throw new Error()
        const view = await render(active, command.settings, signal)
        signal.throwIfAborted()
        previous = view
        send({ type: 'view', view })
      }
    }
  } catch (error) {
    send({
      type: 'failure',
      message:
        command.action === 'example'
          ? 'Could not verify or load this example. Try again or open the files on this device.'
          : reason(error),
    })
  }
}
