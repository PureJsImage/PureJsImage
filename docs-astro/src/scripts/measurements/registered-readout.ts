import { mapPoint } from '../../../../src/analysis/registered/frame.ts'
import { button, canvas, element, field, label, menu, put, value } from './registered-controls.ts'
import type { Acquisition, Plane, Point, Preview, Sensitivity } from './registered-model.ts'
import { concise, drawPatch, drawSpectrum } from './registered-plots.ts'

function count(n: number) {
  return n.toLocaleString('en-US')
}

export function displayTrace(data: Acquisition, result?: Preview) {
  const values = result?.arrays.spectrum ?? data.aggregate
  element('trace').hidden = !values
  if (!values) return
  const axis = data.inspection.detectors
    .find((d) => (result ? d.id === data.pair?.detectorDataset : d.axes.length === 1))
    ?.axes.find((a) => a.id === 'energy')
  const coords = axis?.coordinates
  const unit = axis?.unit ?? 'bin'
  const at = (i: number) => (coords && 'origin' in coords ? coords.origin + coords.step * i : i)
  const bin = field('bin')
  bin.max = String(values.length - 1)
  if (value('bin') >= values.length || value('bin') < 0) put('bin', 0)
  const k = value('bin')
  const n = values[k]
  label(
    'bin-value',
    n === undefined ? 'Choose a valid index' : `${concise(at(k))} ${unit} · ${count(n)} counts`,
  )
  label('trace-title', result ? 'Native spectrum' : 'Stored spectrum · no spatial assignment')
  label(
    'trace-label',
    `${count(result?.summary.total ?? values.reduce((a, b) => a + b, 0))} counts · ${values.length} bins`,
  )
  drawSpectrum(canvas('chart'), values, unit, at, result)
}

export function displayCounts(data: Acquisition, result: Preview) {
  const { job, summary, arrays, work, execution } = result
  const { x, y, width } = job.region.bounds
  const positions: string[] = []
  for (let i = 0; i < arrays.mask.length && positions.length < 64; i++) {
    if (arrays.mask[i]) positions.push(`(${x + (i % width)},${y + Math.floor(i / width)})`)
  }
  label('count', count(summary.included))
  for (const [i, key] of ['A', 'B'].entries()) {
    const window = summary.windows[i]
    label(`total-${key}`, window ? count(window.counts) : '—')
    label(`label-${key}`, `Window ${window?.name ?? key}`)
  }
  label(
    'result',
    `${count(summary.total)} counts · ${summary.outsideRoi} outside the region${job.region.outsideOverlap ? ` · ${job.region.outsideOverlap} outside overlap` : ''} · ${summary.invalid} invalid${job.region.clipped ? ' · clipped to overlap' : ''}`,
  )
  label(
    'indices',
    `Zero-based (column,row) · ${positions.join(' ')}${summary.included > positions.length ? ' … first 64' : ''}`,
  )
  label(
    'costs',
    `Detector plan and actual · ${job.costs.detectorCalls} / ${work.detector.calls} spans, ${job.costs.transferBytes} / ${work.detector.transferBytes} source bytes. ${count(work.detector.decodedSamples)} bins, ${count(work.detector.logicalBytes)} logical bytes. Count arrays peaked at ${count(work.detector.peakOwnedBytes)} bytes. This preview used ${count(execution.bytes)} source bytes in ${count(execution.reads)} requests. Opening read ${count(data.inspection.costs.metadata.bytes)} metadata bytes plus a ${count(data.inspection.costs.identity.bytes)}-byte identity scan. Saving repeats that scan. Identity limit per pass · ${count(job.limits.maxIdentityBytes)} bytes.`,
  )
}

export function sensitivity(info: Sensitivity) {
  const indices = (items: (typeof info.trials)[number]['added']) =>
    items.count
      ? items.examples.map((p) => `(${p.x},${p.y})`).join(' ') +
        (items.count > items.examples.length ? ` … ${items.count} total` : '')
      : 'none'
  const details = info.trials.map(
    (t) =>
      `${t.axis} ${t.delta} · ${t.totals.map((w) => w.counts ?? 'empty').join(' / ')}\nAdded ${indices(t.added)}. Removed ${indices(t.removed)}.`,
  )
  label(
    'sensitivity',
    `Sensitivity range for pair ${info.index + 1} at ±${info.tolerance} detector pixels\n${info.range.map((w) => `${w.name} ${w.minimum ?? 'empty'} to ${w.maximum ?? 'empty'}`).join(' · ')} counts\n${details.join('\n')}\nFour separate refits. This is not a confidence interval.`,
  )
}

export function patchInfo(result: Preview, image: Plane) {
  const { job, summary, work, arrays } = result
  const grid = job.patches,
    settings = job.request.patches
  if (!grid || !settings || !arrays.stitch || !summary.patches) return
  const size = settings.size,
    n = size[0] * size[1]
  field('patch').max = String(grid.count)
  if (!Number.isInteger(value('patch')) || value('patch') > grid.count || value('patch') < 1)
    put('patch', 1)
  const index = value('patch') - 1
  const patch = grid.geometry[index]
  if (!patch) return
  const at = 2 * index * n
  element('patch-pair').hidden = !arrays.patches
  let validity = 'Patch thumbnails unavailable above the 16 MiB sample limit.'
  if (arrays.patches) {
    const valid = arrays.patches.subarray(at + n, at + 2 * n)
    drawPatch(canvas('input'), arrays.patches.subarray(at, at + n), size[0], size[1], false)
    drawPatch(canvas('valid'), valid, size[0], size[1], true)
    validity = `${valid.reduce((a, b) => a + b, 0)} of ${n} valid (mint).`
  }
  const origin = mapPoint(patch.toBase, { x: 0, y: 0 })
  const [dx, , , , dy] = grid.gridToBase
  const direct =
    dx === 1 &&
    dy === 1 &&
    grid.gridToBase[2] === image.x &&
    grid.gridToBase[5] === image.y &&
    grid.width === image.width &&
    grid.height === image.height &&
    grid.level === 0 &&
    !settings.scale
  const errorOption = menu('show').querySelector('option[value="error"]')
  if (errorOption instanceof HTMLOptionElement) errorOption.disabled = !direct
  if (!direct && menu('show').value === 'error') menu('show').value = 'grid'
  let error = 0
  if (direct) {
    for (let i = 0; i < grid.width * grid.height; i++) {
      const v = image.values[i * image.channels + settings.channel] ?? Number.NaN
      const expected = settings.threshold === undefined ? v : Number(v >= settings.threshold)
      const weight = arrays.stitch[i + grid.width * grid.height]
      if (!Number.isFinite(v) ? !!weight : !weight || expected !== arrays.stitch[i]) error++
    }
  }
  const reads = work.patches
  label(
    'patch-info',
    `${grid.count} patches · level ${grid.level} · step ${concise(dx)} × ${concise(dy)} base px · ${settings.sampling}\nOrigin (${concise(origin.x)}, ${concise(origin.y)}) · core ${patch.core.width} × ${patch.core.height} · ${validity} Yellow outlines the input and green the owned core.`,
  )
  // Test ownership in the original grid. A fractional step can move an
  // exact seam to either side of an edge on a round trip through base pixels.
  const gx = Math.floor(grid.width * 0.4),
    gy = Math.floor(grid.height * 0.5)
  const seam = mapPoint(grid.gridToBase, { x: gx, y: gy })
  const owners = grid.geometry.filter((p) => {
    const x = gx - p.x,
      y = gy - p.y
    return (
      x >= p.core.x && x < p.core.x + p.core.width && y >= p.core.y && y < p.core.y + p.core.height
    )
  })
  const hits = grid.geometry.filter((p) => {
    const x = gx - p.x,
      y = gy - p.y
    return x >= 0 && x < size[0] && y >= 0 && y < size[1]
  })
  label(
    'seam',
    `Point (${concise(seam.x)}, ${concise(seam.y)}) in base pixels touches ${hits.length} patches. Core owner · ${owners.length ? owners.map((p) => p.index + 1).join(', ') : 'none'}.`,
  )
  label(
    'stitch',
    `${summary.patches.covered} of ${grid.width * grid.height} covered · ${settings.policy}. ${direct ? `${error} differing pixels against direct processing.` : 'Direct error view requires native spacing.'} ${reads?.tiles} input blocks, ${count(reads?.bytes ?? 0)} numeric bytes. Limits used in planning · ${count(job.costs.patchWorkingBytes)} patch bytes and ${count(reads?.stitchWorkingBytes ?? 0)} stitch bytes.`,
  )
}

export function particleBounds(result: Preview): Point[] {
  const grid = result.job.patches,
    data = result.arrays.stitch
  if (!grid || !data || result.job.request.patches?.threshold === undefined)
    throw new Error('Run the threshold predictor first.')
  let left = grid.width,
    top = grid.height,
    right = 0,
    bottom = 0
  for (let i = 0; i < grid.width * grid.height; i++) {
    if (data[i] !== 1) continue
    const x = i % grid.width,
      y = Math.floor(i / grid.width)
    left = Math.min(left, x)
    right = Math.max(right, x + 1)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y + 1)
  }
  if (left >= right || top >= bottom)
    throw new Error('The threshold selected no foreground. Lower the cutoff.')
  const { extent } = result.job.request.patches
  const { axes } = result.job.image.descriptor
  const maxX = extent ? extent.x + extent.width : axes.find((a) => a.id === 'x')?.length
  const maxY = extent ? extent.y + extent.height : axes.find((a) => a.id === 'y')?.length
  if (maxX === undefined || maxY === undefined) throw new Error('Missing image dimensions.')
  const end = mapPoint(grid.gridToBase, { x: right, y: bottom })
  return [
    mapPoint(grid.gridToBase, { x: left, y: top }),
    { x: Math.min(maxX, end.x), y: Math.min(maxY, end.y) },
  ]
}
export function actions(busy: boolean, preview?: Preview) {
  const oversized = !!preview && preview.job.costs.subsetBytes > preview.job.limits.maxSubsetBytes
  field('embed').disabled = busy || oversized
  if (oversized) field('embed').checked = false
  element('subset-note').hidden = !oversized
  for (const name of ['save', 'request', 'plan', 'verify', 'focus'])
    button(name).disabled = busy || !preview
  button('particle').disabled = busy || preview?.job.request.patches?.threshold === undefined
  button('test').disabled = busy || !preview?.job.alignment.diagnostics
  button('cancel').hidden = !busy
}
