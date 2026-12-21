import { isDedicatedWorkerMessage } from '../worker-message.ts'
import {
  bytes,
  control,
  controls,
  dimensions,
  el,
  hasEdits,
  input,
  show,
  text,
} from './controls.ts'
import { type Command, isSample, type LocalFile, pageSize, type Reply, type View } from './model.ts'
import { type Language, snippet } from './snippets.ts'

const anchor = (id: string) => control(id, HTMLAnchorElement)
const button = (id: string) => control(id, HTMLButtonElement)
const titleFor = {
  open: 'No display plane',
  partial: 'Select a dataset',
  ambiguous: 'More than one match',
  'missing-companion': 'A companion file is missing',
  unsupported: 'No reader opened this file',
  recognized: 'Format recognized',
  malformed: 'Incomplete or malformed file',
  unreadable: 'Could not read the file',
  'limit-exceeded': 'Read limit reached',
}

export function startInspector() {
  let id = 0
  let worker: Worker | undefined
  let current: View | undefined
  let page = 0
  let language: Language = 'browser'
  let local: LocalFile[] = []
  const urls = new Set<string>()
  const cards = new Map<string, HTMLButtonElement>()
  const image = control('rendered', HTMLImageElement)
  const kind = control('example-kind', HTMLSelectElement)
  const paint = controls((settings) => send({ action: 'change', settings }))

  function link(blob: Blob) {
    const url = URL.createObjectURL(blob)
    urls.add(url)
    return url
  }
  function release() {
    for (const url of urls) URL.revokeObjectURL(url)
    urls.clear()
    image.removeAttribute('src')
    anchor('inventory').removeAttribute('href')
    anchor('download').removeAttribute('href')
    cards.clear()
    el('groups').replaceChildren()
  }
  function busy(wait: boolean, updating = false) {
    show('progress', wait)
    show('problem', false)
    el('result').setAttribute('aria-busy', String(wait))
    text('progress-text', updating ? 'Updating selection…' : 'Reading files on this device…')
    button('copy').disabled = wait
    button('copy-inspection').disabled = wait
    anchor('download').hidden = wait
    if (wait && !updating) show('result', false)
    if (wait) {
      text('copied', '')
      text('json-status', '')
    }
  }
  function showReport(visible: boolean) {
    show('report', visible)
    button('show-json').setAttribute('aria-expanded', String(visible))
    text('show-json', visible ? 'Hide JSON' : 'View JSON')
  }
  function validateSelection() {
    const invalid = [...el('workbench').querySelectorAll('input:invalid')].some(
      (field) => !field.closest('[hidden]'),
    )
    const pending = invalid || (current !== undefined && hasEdits(current))
    el('workbench').toggleAttribute('data-unresolved', pending || !current?.preview)
    show('invalid-selection', invalid)
    show('reproduce', !pending)
    show('selection-report', !pending && !!current?.preview)
    show('jump', !pending)
    show('output', !pending && !!current?.preview)
  }
  el('workbench').addEventListener('input', validateSelection)
  function reset() {
    id++
    worker?.terminate()
    worker = undefined
    release()
    busy(false)
    current = undefined
    local = []
    page = 0
    showReport(false)
    kind.value = 'selection'
    for (const node of [
      'snippet',
      'binding',
      'details',
      'operations',
      'selection-details',
      'json-status',
      'current-name',
      'original',
      'known',
      'issue',
      'skipped',
      'problem',
    ])
      text(node, '')
    el('point-inputs').replaceChildren()
    el('axes').replaceChildren()
    show('result', false)
    show('zarr-warning', false)
    show('chooser', true)
    show('sample-credits', true)
  }
  function fail(message: string) {
    reset()
    text('problem', message)
    show('problem', true)
  }
  function send(command: Command) {
    const start = command.action === 'example' || command.action === 'files'
    if (start) {
      reset()
      if (command.action === 'files') local = command.files
      try {
        worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      } catch {
        fail('This browser cannot start the inspector worker. Try another browser.')
        return
      }
      worker.addEventListener('message', receive)
      worker.addEventListener('error', (event) => {
        event.preventDefault()
        if (event.currentTarget === worker)
          fail('The inspector stopped. Try a smaller file or fewer files at once.')
      })
    }
    if (!worker) return
    if (command.action !== 'change') {
      current = undefined
      showReport(false)
      show('chooser', false)
      show('sample-credits', false)
      release()
    }
    busy(true, command.action === 'change')
    worker.postMessage({ ...command, id: ++id })
  }
  function code() {
    if (!current) return
    show('example-kind', !!current.preview)
    const result = snippet(current, language, kind.value === 'inspect')
    text('snippet', result.code)
    text('binding', result.binding)
    text(
      'copy',
      language === 'cli'
        ? 'Copy CLI command'
        : language === 'html'
          ? 'Copy HTML'
          : 'Copy JavaScript',
    )
    text('copied', '')
    for (const target of el('languages').querySelectorAll('button'))
      target.setAttribute('aria-pressed', String(target.dataset.code === language))
  }
  function present(list: boolean) {
    busy(false)
    show('chooser', false)
    show('result', true)
    show('item', !list)
    show('gallery', list)
    show('jump', !list)
  }
  function gallery(reply: Extract<Reply, { type: 'list' }>) {
    present(true)
    page = reply.page
    const { summary } = reply
    text('current-name', reply.demo ? 'Mixed collection' : 'Local collection')
    text(
      'original',
      `${summary.files} files · ${summary.groups} groups · ${summary.open} open · ${summary.attention} ${summary.attention === 1 ? 'needs' : 'need'} attention`,
    )
    show('collection-back', false)
    show('sample-credits', reply.demo)
    show('skipped', !!summary.skipped)
    text(
      'skipped',
      `${summary.skipped} skipped. ${reply.skipped.map((s) => `${s.path} (${s.reason})`).join(', ')}`,
    )
    anchor('inventory').href = link(reply.inventory)
    const count = Math.ceil(summary.groups / pageSize)
    show('pages', count > 1)
    text('page-number', `Page ${page + 1} of ${count}`)
    button('previous-page').disabled = page === 0
    button('next-page').disabled = page + 1 >= count
    for (const entry of reply.entries) {
      const { primary, status, members, datasets } = entry
      const card = document.createElement('button')
      card.type = 'button'
      const thumbnail = document.createElement('span')
      thumbnail.className = 'thumb'
      thumbnail.textContent = status === 'open' ? 'Preparing…' : titleFor[status]
      const name = document.createElement('strong')
      name.textContent = primary
      name.dir = 'auto'
      const facts = document.createElement('span')
      const d = datasets[0]
      const control = reply.demo && primary === 'missing/square.hdr'
      facts.textContent = [
        control ? 'Incomplete control' : entry.format,
        d?.width && d.height ? dimensions(d.width, d.height) : '',
        members.length > 1 ? `${members.length} files` : '',
      ]
        .filter(Boolean)
        .join(' · ')
      const note = document.createElement('small')
      note.textContent =
        status !== 'open' ? (entry.message ?? '') : (entry.differences?.join(', ') ?? '')
      card.append(thumbnail, name, facts, note)
      card.onclick = () => send({ action: 'show', primary })
      el('groups').append(card)
      cards.set(primary, card)
    }
  }
  function thumbnail(reply: Extract<Reply, { type: 'thumb' }>) {
    const card = cards.get(reply.primary)
    const holder = card?.querySelector('.thumb')
    const hint = card?.querySelector('small')
    if (!holder || !hint) return
    if (reply.blob) {
      const img = new Image()
      img.alt = ''
      img.src = link(reply.blob)
      holder.replaceChildren(img)
      if (reply.plane)
        hint.textContent = [reply.plane, hint.textContent].filter(Boolean).join(' · ')
    } else {
      if (holder.textContent === 'Preparing…') holder.textContent = 'Inspect metadata'
      hint.textContent =
        reply.primary === 'missing/square.hdr' && !local.length
          ? 'Header only. Add square.bin to read the bands.'
          : (reply.issue ?? '')
    }
  }

  function detail(view: View, newItem: boolean) {
    const { dataset, inspection, source, settings, preview, blob } = view
    const { status, image: photo, datasetCount } = inspection
    present(false)
    current = view
    show('collection-back', view.inCollection)
    show('sample-credits', false)
    const label = source === 'control' ? 'Missing data control' : view.primary
    text('current-name', label)
    const facts = [
      inspection.format || inspection.reader?.id,
      dataset?.width && dataset.height ? dimensions(dataset.width, dataset.height) : '',
      photo?.bitDepth ? `${photo.bitDepth}-bit` : dataset?.sampleType,
      photo && dataset?.channels
        ? `${dataset.channels} channel${dataset.channels === 1 ? '' : 's'}`
        : '',
      dataset?.frames && dataset.frames > 1 ? `${dataset.frames} frames` : '',
      photo?.orientation && photo.orientation > 4
        ? `displays at ${dimensions(photo.displayWidth, photo.displayHeight)}`
        : '',
      view.members > 1 ? `${view.members} files` : '',
      bytes(view.size),
    ]
    text('original', facts.filter(Boolean).join(' · '))
    const names = { preview: 'Preview', point: 'Read a point', extract: 'Extract NPY' }
    const operations = dataset?.operations.map((item) => names[item]) ?? []
    if (!operations.length)
      text(
        'operations',
        !dataset && datasetCount > 1 ? 'Choose a dataset to see its operations' : 'Inspection only',
      )
    else
      el('operations').replaceChildren(
        ...['Inspect', ...operations].map((label) => {
          const badge = document.createElement('span')
          badge.textContent = label
          return badge
        }),
      )
    for (const node of el('credits').querySelectorAll('[data-source]')) {
      if (node instanceof HTMLElement)
        node.hidden =
          node.dataset.source !== (['control', 'header'].includes(source) ? 'apple' : source)
    }
    show('credits', source !== 'local')
    const multi = datasetCount > 1
    show('dataset-picker', multi)
    if (multi) {
      const field = input('dataset')
      field.max = String(datasetCount - 1)
      field.value = String(dataset?.index ?? 0)
      const choices = inspection.datasets
        .map((d) =>
          [String(d.index), d.id, d.axes.map((a) => `${a.id} ${a.length}`).join(' × ')]
            .filter(Boolean)
            .join(' · '),
        )
        .join(' / ')
      text(
        'dataset-options',
        `${datasetCount} datasets. Choose index 0–${datasetCount - 1}. ${choices}`,
      )
    }
    show('notice', !!view.notice || (!settings && (!multi || !!dataset || status !== 'open')))
    text('issue-title', view.notice || photo ? 'Preview unavailable' : titleFor[status])
    text(
      'issue',
      view.notice ??
        (source === 'header' || source === 'control'
          ? 'The header describes a 120-band cube. Add square.bin to read its pixels.'
          : (inspection.message ??
            'The reader could not confirm a displayable X/Y plane. Check the inspection JSON.')),
    )
    text(
      'known',
      !settings && dataset ? dataset.axes.map((a) => `${a.id} ${a.length}`).join(' · ') : '',
    )
    show('recover', source === 'header' && status === 'missing-companion')
    show(
      'more',
      source === 'local' &&
        (status === 'missing-companion' || status === 'partial' || status === 'unsupported'),
    )
    show('workbench', !!settings)
    show('viewer', !!blob)
    paint(view, newItem)
    if (preview && blob) {
      const url = link(blob)
      image.src = url
      el('image-box').style.setProperty('--ratio', String(preview.width / preview.height))
      image.classList.toggle('pixels', preview.width < 160)
      const save = anchor('download')
      save.href = url
      const extension = preview.mimeType === 'image/jpeg' ? 'jpg' : 'png'
      save.download = `preview.${extension}`
      save.textContent = `Download ${extension === 'jpg' ? 'JPEG' : 'PNG'}`
      text('preview-size', `${dimensions(preview.width, preview.height)} · ${bytes(blob.size)}`)
      text(
        'saved',
        settings?.frame !== undefined
          ? `Frame ${settings.frame} only`
          : photo && blob.size < view.size
            ? `${((1 - blob.size / view.size) * 100).toFixed(1)}% smaller`
            : '',
      )
    }
    text('details', JSON.stringify(inspection, null, 2))
    text(
      'selection-details',
      preview
        ? JSON.stringify({ preview, byteLength: blob?.size, points: view.points }, null, 2)
        : '',
    )
    validateSelection()
    code()
  }
  async function receive(event: MessageEvent<Reply & { id: number }>) {
    if (!isDedicatedWorkerMessage(event) || event.currentTarget !== worker) return
    const reply = event.data
    if (reply.id !== id && reply.id !== 0) return
    if (reply.type === 'failure') return fail(reply.message)
    if (reply.type === 'thumb') return thumbnail(reply)
    const newItem = !current
    if (reply.type === 'list') gallery(reply)
    else {
      const token = id
      if (reply.view.blob && reply.view.preview) {
        const url = link(reply.view.blob)
        const check = new Image()
        try {
          check.src = url
          await check.decode()
          if (
            check.naturalWidth !== reply.view.preview.width ||
            check.naturalHeight !== reply.view.preview.height
          )
            throw new Error()
        } catch {
          if (id === token) fail('The browser could not decode the preview. Try another format.')
          return
        } finally {
          URL.revokeObjectURL(url)
          urls.delete(url)
        }
      }
      if (id !== token) return
      release()
      detail(reply.view, newItem)
    }
    if (newItem) {
      const heading = el('current-name')
      heading.focus({ preventScroll: true })
      const top = heading.getBoundingClientRect().top
      if (top < 70 || top > innerHeight * 0.6)
        heading.scrollIntoView({ block: 'start', behavior: 'instant' })
    }
  }

  function openFiles(selected: FileList, folder = false, append = false) {
    if (!selected.length) return
    if (selected.length + (append ? local.length : 0) > 8192)
      return fail('Choose at most 8,192 files.')
    const extra = Array.from(selected, (input) => {
      const path = folder ? input.webkitRelativePath : ''
      const base =
        append && current ? current.primary.slice(0, current.primary.lastIndexOf('/') + 1) : ''
      return { input, name: path ? path.slice(path.indexOf('/') + 1) : base + input.name }
    })
    const files = append ? [...local, ...extra] : extra
    if (files.some((f) => !f.name || f.name.length > 1024))
      return fail('Use a shorter relative name.')
    send({ action: 'files', files })
    if (folder) {
      const paths = new Set(Array.from(selected, (file) => file.webkitRelativePath))
      const missing = Array.from(paths).some((path) => {
        const end = path.toLowerCase().indexOf('.zarr/')
        if (end < 0) return false
        const root = path.slice(0, end + '.zarr/'.length)
        return !['.zgroup', '.zarray', 'zarr.json'].some((name) => paths.has(root + name))
      })
      show('zarr-warning', missing)
    }
  }
  for (const [key, picker] of [
    ['choose-files', 'pick-files'],
    ['choose-folder', 'pick-folder'],
    ['more', 'pick-more'],
  ] as const) {
    const element = input(picker)
    button(key).onclick = () => element.click()
    element.onchange = () => {
      if (element.files) openFiles(element.files, picker === 'pick-folder', picker === 'pick-more')
      element.value = ''
    }
  }
  show('choose-folder', 'webkitdirectory' in input('pick-folder'))
  const drop = el('inspector')
  drop.ondragover = (e) => {
    e.preventDefault()
    drop.classList.add('drag')
  }
  drop.ondragleave = (e) => {
    if (!(e.relatedTarget instanceof Node) || !drop.contains(e.relatedTarget))
      drop.classList.remove('drag')
  }
  drop.ondrop = (e) => {
    e.preventDefault()
    drop.classList.remove('drag')
    if (e.dataTransfer) openFiles(e.dataTransfer.files)
  }
  for (const example of drop.querySelectorAll('button[data-sample]')) {
    if (!(example instanceof HTMLButtonElement)) continue
    const sample = example.dataset.sample
    if (isSample(sample)) example.onclick = () => send({ action: 'example', sample })
  }
  button('recover').onclick = () => send({ action: 'example', sample: 'apple' })
  button('reset').onclick = button('stop').onclick = () => {
    reset()
    button('choose-files').focus()
  }
  button('collection-back').onclick = () => send({ action: 'browse', page })
  button('previous-page').onclick = () => send({ action: 'browse', page: page - 1 })
  button('next-page').onclick = () => send({ action: 'browse', page: page + 1 })
  button('use-dataset').onclick = () => {
    const n = input('dataset')
    if (current && n.reportValidity())
      send({ action: 'show', primary: current.primary, dataset: n.valueAsNumber })
  }
  for (const option of el('languages').querySelectorAll('button')) {
    const key = option.dataset.code
    if (key === 'cli' || key === 'browser' || key === 'node' || key === 'html')
      option.onclick = () => {
        language = key
        code()
      }
  }
  kind.onchange = code
  button('show-json').onclick = () => showReport(el('report').hasAttribute('hidden'))
  button('copy').onclick = () => copyText('snippet', 'copied')
  button('copy-inspection').onclick = () => copyText('details', 'json-status')
  async function copyText(source: 'details' | 'snippet', status: string) {
    const block = el(source)
    const value = block.textContent
    if (!value) return
    const token = id
    try {
      await navigator.clipboard.writeText(value)
      if (token === id && value === block.textContent) text(status, 'Copied.')
    } catch {
      if (token !== id || value !== block.textContent) return
      if (source === 'details') showReport(true)
      const range = document.createRange()
      range.selectNodeContents(block)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      text(status, 'Use Copy in your browser to copy the highlighted text.')
    }
  }
  window.addEventListener('pagehide', reset)
}
