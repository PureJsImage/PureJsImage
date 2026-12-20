import type { Alignment } from '../../../../src/analysis/registered/request.ts'
import { isDedicatedWorkerMessage } from '../worker-message.ts'
import {
  boundaries,
  button,
  editLandmarks,
  element,
  field,
  generatedPairs,
  type LoadedRegion,
  label,
  menu,
  setPolygon,
  setRectangle,
  showFit,
  showShape,
  value,
} from './registered-controls.ts'
import {
  configure,
  loadExamples,
  requestFor,
  resetWindows,
  restore,
  sources,
} from './registered-form.ts'
import type { PairCommand, PairReply } from './registered-model.ts'
import { actions, displayCounts, particleBounds, sensitivity } from './registered-readout.ts'
import { scene, type Workspace } from './registered-scene.ts'
import { download } from './spectral-readout.ts'

function saveJson(data: unknown, name: string) {
  download(
    new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' }),
    `${name}.json`,
  )
}

export function startRegistered() {
  void loadExamples()
  const worker = new Worker(new URL('./registered-worker.ts', import.meta.url), { type: 'module' })
  const state: Workspace = { data: undefined, result: undefined, pairs: [], mode: 'spectrum' }
  const view = scene(state, changed, edit, invalidate)
  let id = 0
  let pending = false
  let verify = false
  let physical = true
  let loadedRegion: LoadedRegion | undefined
  let hasPolygon = false
  let names = ['A', 'B']
  let supplied: Alignment | undefined
  let saved: Alignment | undefined
  let timer: number | undefined
  const source = menu('source')
  const message = (text: string) => label('status', text)
  function warning(text: string) {
    label('alert', text)
    element('alert').hidden = !text
  }
  function post(request: PairCommand) {
    worker.postMessage({ ...request, id: ++id })
    pending = request.action !== 'cancel' && request.action !== 'close'
    actions(pending, state.result)
    warning('')
    button('retry').hidden = true
  }
  function stop() {
    window.clearTimeout(timer)
    if (pending) post({ action: 'cancel' })
  }
  function failed(reason: unknown) {
    stop()
    actions(false, state.result)
    warning(reason instanceof Error ? reason.message : String(reason))
    message('Check this selection')
    button('retry').hidden = false
  }
  function invalidate() {
    stop()
    if (state.result) document.dispatchEvent(new Event('measurement-clear'))
    state.result = undefined
    actions(false)
    button('retry').hidden = true
    warning('')
    message('Selection changed')
    for (const key of ['count', 'total-A', 'total-B']) label(key, '—')
    for (const key of ['result', 'matrix', 'evidence', 'sensitivity', 'saved', 'indices', 'costs'])
      label(key, '')
    for (const [i] of state.pairs.entries()) label(`residual-${i}`, '')
    view.refresh()
  }
  function measure() {
    invalidate()
    const { data, pairs } = state
    const pair = data?.pair
    if (!data || !pair) {
      message(data?.inspection.status ?? 'Open an acquisition')
      if (data)
        warning(
          `${data.inspection.requires}. ${data.inspection.pairs.length ? 'Choose an image above.' : data.inspection.status === 'MISSING_IMAGE' ? 'Select a microscope image with the detector files.' : 'A stored spectrum cannot supply spatial counts.'}`,
        )
      return
    }
    if (!supplied && !pairs.length) {
      message('MISSING_ALIGNMENT')
      label('evidence', 'No registration evidence')
      warning(
        'MISSING_ALIGNMENT · Choose Alignment and add paired landmarks or load a request for these exact files. Equal dimensions and file names do not establish a match.',
      )
      return
    }
    const alignment: Alignment = supplied ?? {
      kind: 'landmarks',
      pairId: pair.pairId,
      direction: 'image-to-detector',
      model: menu('model').value === 'similarity' ? 'similarity' : 'affine',
      reflected: field('reflect').checked,
      pairs,
    }
    try {
      const request = requestFor(data, alignment, physical, names, loadedRegion)
      post({ action: 'measure', request })
      message('Measuring native counts…')
    } catch (error) {
      failed(error)
    }
  }
  function changed() {
    if (!state.data) return
    invalidate()
    timer = window.setTimeout(measure, 140)
  }
  function edit() {
    editLandmarks(state.pairs, changed)
    button('bad').disabled = !state.pairs.length
    button('fit-reset').disabled = !saved && !generatedPairs(source.value).length
    menu('model').disabled = field('reflect').disabled = !!supplied
    field('test-point').max = String(state.pairs.length)
  }
  function applyFit(alignment?: Alignment) {
    supplied = alignment?.kind === 'supplied' ? alignment : undefined
    state.pairs =
      alignment?.kind === 'landmarks'
        ? [...alignment.pairs]
        : alignment
          ? []
          : generatedPairs(source.value)
    if (alignment?.kind === 'landmarks') {
      menu('model').value = alignment.model
      field('reflect').checked = alignment.reflected
    } else {
      menu('model').value = 'affine'
      field('reflect').checked = source.value !== 'local'
    }
    edit()
    label(
      'space',
      physical
        ? 'Enter image pixel boundaries. This job saves the corresponding physical coordinates.'
        : 'Enter image pixel boundaries. The top left is (0,0).',
    )
  }
  function clear() {
    state.data = undefined
    state.pairs = []
    saved = supplied = undefined
    loadedRegion = undefined
    hasPolygon = false
    names = ['A', 'B']
    edit()
    invalidate()
    button('focus').hidden = true
    button('load').disabled = true
    element('pair-label').hidden = true
    label('details', '')
    view.reset()
  }
  async function open() {
    clear()
    const name = source.value
    physical = ['A', 'B', 'raw'].includes(name)
    label(
      'provenance',
      name === 'local'
        ? 'Your files · local only'
        : name === 'tiles'
          ? 'Generated tiled TIFF · 12 tiles'
          : name === 'C'
            ? 'Generated · no shared landmarks'
            : 'Generated control · local only',
    )
    const next = ++id
    pending = true
    actions(true)
    message('Opening the acquisition…')
    try {
      const files = await sources(name)
      if (id !== next) return
      const iprDigest = name === 'local' ? field('ipr').value.trim() : ''
      post({
        action: 'open',
        files,
        ...(name === 'local' ? { maxIdentityBytes: Number(menu('limit').value) } : {}),
        ...(iprDigest ? { iprDigest } : {}),
      })
    } catch {
      if (id === next)
        failed('Example unavailable. Reconnect to load this example or select local files.')
    }
  }
  worker.onmessage = (event: MessageEvent<PairReply>) => {
    if (!isDedicatedWorkerMessage(event) || event.data.id !== id) return
    const r = event.data
    if (r.action === 'progress') {
      message(r.label + (r.percent === undefined ? '…' : ` · ${r.percent}%`))
      return
    }
    pending = false
    actions(false, state.result)
    try {
      switch (r.action) {
        case 'error':
          failed(r.message)
          return
        case 'opened':
          state.data = r.data
          configure(r.data, source.value)
          applyFit()
          view.reset()
          measure()
          return
        case 'focused':
          state.data = r.data
          view.reset()
          message('Centered previews · full image coordinates')
          return
        case 'restored': {
          if (!state.data) return
          const restored = restore(state.data, r.request)
          state.data = r.data
          view.reset()
          loadedRegion = restored.loadedRegion
          hasPolygon = r.request.recipe.roi.geometry.kind === 'polygon'
          names = restored.names
          physical = restored.physical
          if (r.embed !== undefined) field('embed').checked = r.embed
          saved = r.request.alignment
          applyFit(saved)
          measure()
          return
        }
        case 'measured':
          if (!state.data) return
          state.result = r.data
          message(
            `Preview · ${r.data.job.alignment.diagnostics ? 'landmark fit' : 'supplied matrix'}`,
          )
          displayCounts(state.data, r.data)
          showFit(r.data, supplied)
          actions(false, r.data)
          view.refresh()
          return
        case 'sensitivity':
          message('Four refits complete')
          sensitivity(r.data)
          return
        case 'saved':
          if (!state.result) return
          saved = r.job.request.alignment
          button('fit-reset').disabled = false
          message('Result checked')
          label(
            'saved',
            r.files.has('samples.npy')
              ? 'Embedded samples reproduced the counts. Open the verifier to compare the originals.'
              : 'Integrity checked. Supply the originals to reproduce this result.',
          )
          if (verify)
            document.dispatchEvent(new CustomEvent('measurement-bundle', { detail: r.files }))
          else download(r.zip, 'registered-result.zip')
          return
      }
    } catch (error) {
      failed(error)
    }
  }
  worker.onerror = () => failed('Worker unavailable. Reload the page or use the CLI.')
  source.onchange = open
  button('reset').onclick = () => {
    view.tab('spectrum')
    void open()
  }
  button('open').onclick = () => field('files').click()
  field('files').onchange = () => {
    if (!field('files').files?.length) return
    source.value = 'local'
    void open()
  }
  field('ipr').oninput = () => {
    if (source.value === 'local') {
      clear()
      message('Calibration changed')
      button('retry').hidden = false
    }
  }
  button('focus').onclick = () => {
    if (!state.result) return
    post({ action: 'focus' })
    message('Reading centered previews…')
  }
  menu('limit').onchange = () => {
    if (source.value === 'local') void open()
  }
  field('ipr').onchange = () => {
    if (source.value === 'local') void open()
  }
  button('cancel').onclick = () => {
    stop()
    message('Cancelled')
    button('retry').hidden = false
    button('retry').focus()
  }
  button('retry').onclick = () => {
    if (state.data) measure()
    else void open()
  }
  menu('pair').onchange = () => {
    const pairId = menu('pair').value
    if (!pairId) {
      void open()
      return
    }
    clear()
    message('Reading the selected planes…')
    post({ action: 'select', pairId })
  }
  button('load').onclick = () => field('request-file').click()
  field('request-file').onchange = () => {
    const file = field('request-file').files?.[0]
    field('request-file').value = ''
    if (!file || !state.data) return
    invalidate()
    post({ action: 'restore', file })
    message('Checking this request against the current pair…')
  }
  menu('shape').onchange = () => {
    // Start the first polygon at the current rectangle. Toggling the shape
    // must not overwrite vertices the user has already drawn or imported.
    if (menu('shape').value === 'polygon' && !hasPolygon) {
      menu('shape').value = 'rectangle'
      setPolygon(boundaries())
      menu('shape').value = 'polygon'
      hasPolygon = true
    }
    view.polygon(false)
    showShape()
    changed()
  }
  menu('unit').onchange = () => {
    if (state.data) resetWindows(state.data)
    changed()
  }
  for (const id of [
    'vertices',
    'x',
    'y',
    'width',
    'height',
    'A-from',
    'A-to',
    'B-from',
    'B-to',
    'model',
    'reflect',
    'size',
    'overlap',
    'halo',
    'spacing',
    'spacing-unit',
    'channel',
    'predict',
    'padding',
    'cutoff',
    'patch-enabled',
    'area-x',
    'area-y',
    'area-width',
    'area-height',
  ])
    element(id).oninput = changed
  button('measure').onclick = measure
  button('run').onclick = () => {
    field('patch-enabled').checked = true
    measure()
  }
  button('tiles').onclick = () => {
    source.value = 'tiles'
    void open()
  }
  button('add').onclick = () => {
    if (!state.data?.pair) return
    supplied = undefined
    state.pairs.push({
      from: { x: Number.NaN, y: Number.NaN },
      to: { x: Number.NaN, y: Number.NaN },
    })
    edit()
    invalidate()
    element('points').querySelectorAll('input')[4 * state.pairs.length - 4]?.focus()
  }
  button('clear').onclick = () => {
    supplied = undefined
    state.pairs = []
    edit()
    measure()
  }
  button('fit-reset').onclick = () => {
    applyFit(saved)
    measure()
  }
  button('bad').onclick = () => {
    const first = state.pairs[0]
    if (!first) return
    state.pairs[0] = { ...first, to: { ...first.to, x: first.to.x - 2.5 } }
    edit()
    measure()
  }
  button('test').onclick = () => {
    post({ action: 'sensitivity', index: value('test-point') - 1, tolerance: value('tolerance') })
    message('Refitting the selected landmark…')
  }
  for (const id of ['test-point', 'tolerance'])
    field(id).oninput = () => {
      stop()
      label('sensitivity', '')
    }
  button('particle').onclick = () => {
    if (!state.result) return
    try {
      const [a, b] = particleBounds(state.result)
      if (!a || !b) return
      menu('shape').value = 'rectangle'
      setRectangle(a.x, a.y, b.x - a.x, b.y - a.y)
      showShape()
      view.tab('spectrum')
      measure()
      label(
        'space',
        'Bounding rectangle of the stitched foreground in image pixels. Gaps inside this rectangle also count.',
      )
      field('x').focus()
    } catch (error) {
      failed(error)
    }
  }
  button('request').onclick = () => {
    if (state.result) saveJson(state.result.job.request, 'request')
  }
  button('plan').onclick = () => {
    if (state.result) saveJson(state.result.job, 'plan')
  }
  for (const key of ['save', 'verify'])
    button(key).onclick = () => {
      verify = key === 'verify'
      post({ action: 'save', embed: field('embed').checked })
      message('Rechecking and saving…')
    }
  const hash = window.location.hash
  view.tab(hash === '#patches' ? 'patches' : hash === '#alignment' ? 'alignment' : 'spectrum')
  if (hash === '#patches') source.value = 'tiles'
  void open()
  window.addEventListener('pagehide', () => {
    clear()
    post({ action: 'close' })
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void open()
  })
}
