import { throwIfAborted } from '../../../../src/abort.ts'
import {
  coordinateFrame,
  createRegisteredBundle,
  landmarkSensitivity,
  mapPoint,
  openRegisteredBundle,
  parseRegisteredRequest,
  planPatches,
  planRegisteredSpectrum,
  type RegisteredPlan,
  type RegisteredSession,
  readPatches,
  registerFrames,
  verifyRegisteredMeasurement,
} from '../../../../src/analysis/registered/index.ts'
import { registeredSummary } from '../../../../src/analysis/registered/result.ts'
import { ImageError, invalidInput } from '../../../../src/errors.ts'
import { rasterSampleBytes } from '../../../../src/raster.ts'
import {
  arrayValue,
  finiteNumber,
  positiveInteger,
  recordValue,
  requiredString,
  type ScientificDataset,
} from '../../../../src/scientific/dataset.ts'
import { readRasterSample } from '../../../../src/scientific/samples.ts'
import { maxZipBytes, readZip, storeZip } from './archive.ts'
import { openPair } from './registered-input.ts'
import type { Acquisition, PairCommand, PairReply, Plane, Point } from './registered-model.ts'

function localFile(value: unknown) {
  if (!(value instanceof File)) throw invalidInput('Select a local file.')
  return value
}

function command(task: Record<string, unknown>): PairCommand {
  const { action } = task
  switch (action) {
    case 'open':
      return {
        action,
        files: arrayValue(task.files, 'files').map(localFile),
        ...(task.maxIdentityBytes !== undefined
          ? { maxIdentityBytes: positiveInteger(task.maxIdentityBytes, 'Identity budget') }
          : {}),
        ...(task.iprDigest ? { iprDigest: requiredString(task.iprDigest, 'IPR digest') } : {}),
      }
    case 'select':
      return { action, pairId: requiredString(task.pairId, 'Pair ID') }
    case 'measure':
      return { action, request: task.request }
    case 'sensitivity':
      return {
        action,
        index: finiteNumber(task.index, 'Landmark'),
        tolerance: finiteNumber(task.tolerance, 'Tolerance'),
      }
    case 'save':
      if (typeof task.embed === 'boolean') return { action, embed: task.embed }
      break
    case 'restore':
      return { action, file: localFile(task.file) }
    case 'focus':
      return { action }
    case 'cancel':
      return { action }
  }
  throw invalidInput('Unknown measurement action.')
}

const axes = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
// All displayed points stay in full-resolution pixel coordinates. Only the
// read window moves. This avoids using a reduced display pixel as a count.
function crop(frame: Plane['frame'], size: number, center?: Point) {
  const width = Math.min(size, frame.width),
    height = Math.min(size, frame.height)
  const x = center
    ? Math.max(0, Math.min(frame.width - width, Math.floor(center.x - width / 2)))
    : 0
  const y = center
    ? Math.max(0, Math.min(frame.height - height, Math.floor(center.y - height / 2)))
    : 0
  return { x, y, width, height }
}
async function microscope(
  dataset: ScientificDataset,
  sourceId: string,
  datasetId: string,
  signal: AbortSignal,
  center?: Point,
): Promise<Plane> {
  const frame = coordinateFrame(dataset.descriptor, { ...axes, sourceId, datasetId })
  const { x, y, width, height } = crop(frame, 256, center)
  const channels = Math.min(3, dataset.descriptor.components.length)
  const plan = await planPatches(
    dataset,
    {
      binding: frame,
      kind: 'intensity',
      dtype: 'native',
      layout: 'HWC',
      extent: { x, y, width, height },
      size: [width, height],
      channels: Array.from({ length: channels }, (_, i) => i),
      padding: { mode: 'edge' },
      sampling: 'nearest',
      spacing: { x: 1, y: 1, unit: 'pixel' },
    },
    { maxPatches: 1, maxWorkingBytes: 8 * 1024 * 1024 },
  )
  for await (const patch of readPatches(dataset, plan, { signal })) {
    const values = Float64Array.from(patch.data)
    for (let i = 0; i < patch.valid.length; i++)
      if (!patch.valid[i]) values.fill(Number.NaN, i * channels, (i + 1) * channels)
    return { x, y, width, height, channels, values, frame }
  }
  throw invalidInput('No microscope data.')
}

// Integrate a bounded part of the detector against its own XY grid. This cannot align an image.
async function countMap(
  dataset: ScientificDataset,
  sourceId: string,
  datasetId: string,
  signal: AbortSignal,
  center?: Point,
): Promise<Plane> {
  const binding = { ...axes, sourceId, datasetId, seriesAxis: 'energy' }
  const frame = coordinateFrame(dataset.descriptor, binding)
  const fixedIndices = [{ axisId: 'energy', index: 0 }]
  const from = coordinateFrame(dataset.descriptor, { ...axes, sourceId, datasetId, fixedIndices })
  const grid = registerFrames(from, frame, [1, 0, 0, 0, 1, 0], {
    kind: 'reader',
    reference: 'Same detector XY axes across all bins',
  })
  const size = Math.min(64, Math.floor(Math.sqrt(16_777_216 / (frame.series?.length ?? 1))))
  const rect = crop(frame, size, center)
  const { width, height } = rect
  const plan = planRegisteredSpectrum(
    { dataset, binding },
    grid,
    {
      roi: {
        schemaVersion: 1,
        id: 'map',
        axisIds: ['x', 'y'],
        fixedIndices,
        coordinateSpace: 'pixel',
        geometry: { kind: 'rectangle', ...rect },
      },
      windows: [],
    },
    { maxSamples: 16_777_216 },
  )
  const values = new Float64Array(width * height)
  await plan.run({
    signal,
    onSamples({ counts, validity, x, y }) {
      for (let i = 0; i < validity.length; i++) {
        let sum = 0
        for (let k = i * plan.channels; k < (i + 1) * plan.channels; k++) sum += counts[k] ?? 0
        values[(y - rect.y) * width + x - rect.x + i] = validity[i] === 1 ? sum : Number.NaN
      }
    },
  })
  return { ...rect, values, frame, channels: 1 }
}

async function aggregate(session: RegisteredSession, signal: AbortSignal) {
  const stored = session.detector.datasets.find((d) => d.descriptor.axes.length === 1)
  const axis = stored?.descriptor.axes[0]
  if (!stored || !axis || axis.length > 65536) return
  const dataset = await session.detector.openDataset(stored.id, { signal })
  if (!dataset.readSeries) return
  const values = new Float64Array(axis.length)
  for await (const row of dataset.readSeries({ axisId: axis.id, fixedIndices: [], signal })) {
    const { sampleType } = row.format
    const view = new DataView(row.data.buffer, row.data.byteOffset, row.data.byteLength)
    const bytes = rasterSampleBytes(sampleType)
    for (let i = 0; i < row.length; i++)
      values[row.start + i] = readRasterSample(row.data, view, i * bytes, sampleType)
  }
  return values
}

async function inspect(
  session: RegisteredSession,
  signal: AbortSignal,
  pairId?: string,
  focus?: RegisteredPlan,
): Promise<Acquisition> {
  const { inspection } = session
  const pair = pairId
    ? inspection.pairs.find((p) => p.pairId === pairId)
    : inspection.pairs.length === 1
      ? inspection.pairs[0]
      : undefined
  if (pairId && !pair) throw invalidInput('Select a pair from the current acquisition.')
  const bounds = focus?.region.bounds
  const center = bounds
    ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
    : undefined
  const sourceId = pair?.pairId ?? 'preview'
  const imageId =
    pair?.imageDataset ??
    (inspection.images.length === 1 && inspection.images[0]?.valid
      ? inspection.images[0].id
      : undefined)
  const mapId =
    pair?.detectorDataset ??
    inspection.detectors.find((d) => d.id === 'map' || d.id === 'map/0')?.id
  const image =
    imageId && session.microscope
      ? await microscope(
          await session.microscope.openDataset(imageId, { signal }),
          sourceId,
          imageId,
          signal,
          focus && center ? mapPoint(focus.alignment.inverse, center) : undefined,
        )
      : undefined
  const detector = mapId
    ? await countMap(
        await session.detector.openDataset(mapId, { signal }),
        `${sourceId}-detector`,
        mapId,
        signal,
        center,
      )
    : undefined
  const stored = await aggregate(session, signal)
  return {
    inspection,
    ...(image ? { image } : {}),
    ...(detector ? { detector } : {}),
    ...(stored ? { aggregate: stored } : {}),
    ...(pair ? { pair } : {}),
  }
}

let session: RegisteredSession | undefined
let job: RegisteredPlan | undefined
let pending: AbortController | undefined
let latest = 0
let tail = Promise.resolve()

async function execute(id: number, task: PairCommand, signal: AbortSignal) {
  const send = (reply: PairReply) => {
    if (id === latest && !signal.aborted) self.postMessage(reply)
  }
  let previous = -1
  function onIdentityProgress(read: number, total: number) {
    const percent = Math.floor((100 * read) / total)
    if (previous === percent) return
    previous = percent
    send({
      id,
      action: 'progress',
      label: task.action === 'save' ? 'Rechecking originals' : 'Checking source identity',
      percent,
    })
  }
  if (task.action === 'cancel') return
  if (task.action === 'open') {
    await session?.close()
    session = undefined
    job = undefined
    const opened = await openPair(
      task.files,
      {
        signal,
        onIdentityProgress,
        ...(task.maxIdentityBytes ? { limits: { maxIdentityBytes: task.maxIdentityBytes } } : {}),
      },
      task.iprDigest,
    )
    try {
      send({ id, action: 'progress', label: 'Reading the microscope and detector previews' })
      const data = await inspect(opened, signal)
      throwIfAborted(signal)
      session = opened
      send({ id, action: 'opened', data })
    } catch (error) {
      await opened.close()
      throw error
    }
    return
  }
  if (!session) throw invalidInput('Open the acquisition first.')
  if (task.action === 'select') {
    job = undefined
    send({ id, action: 'opened', data: await inspect(session, signal, task.pairId) })
    return
  }
  if (task.action === 'restore') {
    const file = task.file
    const zip = /\.zip$/iu.test(file.name)
    if (file.size > (zip ? maxZipBytes : 1048576))
      throw invalidInput('Choose a request up to 1 MiB or a ZIP up to 64 MiB.')
    const raw: unknown = zip
      ? (await openRegisteredBundle(readZip(new Uint8Array(await file.arrayBuffer())), { signal }))
          .prepared.job.request
      : JSON.parse(await file.text())
    const request = parseRegisteredRequest(raw)
    const plan = await session.plan(request, { signal })
    const data = await inspect(session, signal, plan.request.alignment.pairId, plan)
    send({ id, action: 'restored', request: plan.request, data })
    return
  }
  if (task.action === 'measure') {
    job = undefined
    const request = parseRegisteredRequest(task.request)
    const result = await session.preview(request, { embedSubset: !!request.patches, signal })
    const {
      arrays: { samples: _samples, ...arrays },
      ...rest
    } = result
    const summary = registeredSummary(result.job, result.arrays)
    throwIfAborted(signal)
    job = result.job
    send({ id, action: 'measured', data: { ...rest, arrays, summary } })
    return
  }
  if (!job) throw invalidInput('Measure a selection first.')
  if (task.action === 'focus') {
    send({
      id,
      action: 'focused',
      data: await inspect(session, signal, job.request.alignment.pairId, job),
    })
    return
  }
  if (task.action === 'sensitivity') {
    const { alignment, recipe } = job.request
    if (alignment.kind !== 'landmarks') throw invalidInput('Sensitivity needs a landmark fit.')
    const { from, binding, detector } = await session.select(
      job.request.imageDataset,
      job.request.detectorDataset,
      { signal },
    )
    const data = await landmarkSensitivity(
      from,
      { dataset: detector.dataset, binding },
      recipe,
      alignment,
      task.index,
      task.tolerance,
      { signal },
    )
    send({ id, action: 'sensitivity', data })
    return
  }
  const result = await session.run(job, { signal, onIdentityProgress, embedSubset: task.embed })
  const { files } = await createRegisteredBundle(result, { signal })
  const report = await verifyRegisteredMeasurement(files, {
    mode: task.embed ? 'subset' : 'integrity',
    signal,
  })
  if (!report.verified) throw invalidInput('The exported samples did not reproduce the result.')
  send({
    id,
    action: 'saved',
    job,
    files,
    zip: new Blob([storeZip(files)], { type: 'application/zip' }),
  })
}

export function receive(input: unknown) {
  const task = recordValue(input, 'Worker command')
  const id = positiveInteger(task.id, 'Command ID')
  if (id <= latest) return
  latest = id
  pending?.abort()
  tail = tail.then(async () => {
    if (id !== latest) return
    pending = new AbortController()
    try {
      await execute(id, command(task), pending.signal)
    } catch (error) {
      if (id !== latest) return
      const message =
        error instanceof ImageError
          ? error.message
          : 'Could not read this selection. Check the file roles and the saved request.'
      self.postMessage({ id, action: 'error', message } satisfies PairReply)
    } finally {
      pending = undefined
    }
  })
}
