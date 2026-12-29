import { isDedicatedWorkerMessage } from '../worker-message.ts'
import type { Reply, Report, RequestData } from './library.ts'
import { defaults, exampleCode, type Host, hosts, maxFile, type Settings } from './settings.ts'

function el(id: string) {
  const node = document.getElementById(id)
  if (!node) throw Error(id)
  return node
}
function add(parent: HTMLElement, tag: string, text = '') {
  const node = document.createElement(tag)
  node.textContent = text
  parent.append(node)
  return node
}
export function startUpload() {
  const gallery = el('gallery'),
    drop = el('drop'),
    settings = el('settings'),
    report = el('report'),
    gate = el('gate'),
    progress = el('progress'),
    use = el('use')
  const controls = document.querySelector<HTMLFormElement>('#controls')
  const pick = document.querySelector<HTMLInputElement>('#pick')
  const pages = document.querySelector<HTMLSelectElement>('#pages select')
  if (!controls || !pick || !pages) throw Error('Missing upload controls')
  const urls: string[] = []
  function url(blob: Blob) {
    const value = URL.createObjectURL(blob)
    urls.push(value)
    return value
  }
  const bytes = (n: number) => `${n.toLocaleString('en-US')} bytes`
  let source: File | undefined,
    selected: HTMLButtonElement | undefined,
    active: Worker | undefined,
    loading: AbortController | undefined
  let timer = 0,
    host: Host = 'Browser',
    choice: Settings = { ...defaults }
  function code() {
    el('snippet').textContent = exampleCode(choice, host)
    el('copy').textContent = 'Copy code'
    for (const button of el('hosts').querySelectorAll('button'))
      button.setAttribute('aria-pressed', String(button.textContent === host))
  }
  for (const button of el('hosts').querySelectorAll('button'))
    button.onclick = () => {
      const next = hosts.find((h) => h === button.textContent)
      if (next) {
        host = next
        code()
      }
    }
  el('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(el('snippet').textContent ?? '')
      el('copy').textContent = 'Copied'
    } catch {
      el('copy').textContent = 'Select the code to copy'
    }
  }
  // Keep the controls still while replacing previews and downloads.
  const reserved = [report, el('outputs'), el('bars')]
  function reserveSpace(reserve: boolean) {
    for (const node of reserved) node.style.minHeight = reserve ? `${node.offsetHeight}px` : ''
  }
  function stop() {
    clearTimeout(timer)
    active?.terminate()
    active = undefined
    loading?.abort()
    loading = undefined
    for (const address of urls.splice(0)) URL.revokeObjectURL(address)
    for (const id of ['before', 'after', 'outputs', 'bars', 'strip', 'legend'])
      el(id).replaceChildren()
    progress.hidden = true
    report.removeAttribute('aria-busy')
    el('failure').textContent = ''
  }
  function reset(message = '') {
    stop()
    reserveSpace(false)
    source = undefined
    choice = { ...defaults }
    controls?.reset()
    pages?.replaceChildren()
    el('quality').textContent = String(defaults.quality)
    el('pages').hidden = true
    el('intro').hidden = gallery.hidden = use.hidden = false
    settings.hidden = report.hidden = gate.hidden = true
    el('failure').textContent = message
    code()
  }
  function back() {
    reset()
    ;(selected ?? pick)?.focus()
  }
  el('cancel').onclick = () => {
    back()
    el('failure').textContent = 'Stopped. Choose a picture to start again.'
  }
  el('back').onclick = back
  el('decline').onclick = back
  function failure(text: string) {
    reset(text)
    el('failure').scrollIntoView({ block: 'center' })
  }
  function show(target: string, blob: Blob, alt: string) {
    const media = blob.type === 'video/mp4' ? document.createElement('video') : new Image()
    if (media instanceof HTMLVideoElement) {
      media.controls = true
      media.muted = true
      media.playsInline = true
      media.setAttribute('aria-label', alt)
    } else media.alt = alt
    media.src = url(blob)
    el(target).append(media)
  }
  function paint(r: Report, file: File, first: boolean) {
    if (!pages) return
    report.hidden = settings.hidden = use.hidden = false
    gate.hidden = progress.hidden = true
    report.removeAttribute('aria-busy')
    const label = selected?.querySelector('strong')?.textContent ?? file.name
    const count = r.source.pages ?? 1
    const pageLabel = count > 1 ? ` · Page ${(choice.frame ?? 1) + 1}` : ''
    el('heading').textContent = label
    el('finding').textContent = r.refused && !r.comparison ? r.refused : r.message
    el('method').textContent = r.label
    const last = r.outputs.at(-1)
    el('afterTitle').textContent = last
      ? `Your ${choice.format.toUpperCase()} · ${last.width} × ${last.height}${pageLabel}`
      : 'No output'
    if (last) show('after', r.still ?? last.blob, `Converted ${label}`)
    else add(el('after'), 'p', r.comparison ? r.refused : 'No copy was saved.')
    if (r.comparison) show('before', r.comparison, r.label)
    else
      add(
        el('before'),
        'p',
        r.simple ?? (r.refused ? 'Cannot promise a fit' : 'No visible change to compare.'),
      )
    const { format, declared, stored, width, height, orientation, bitDepth, frames } = r.source
    el('facts').textContent = [
      format,
      r.parts.length && bytes(r.source.bytes),
      declared ? `Declared ${declared.mimeType}` : 'No declared type',
      stored && `${stored.width} × ${stored.height} stored`,
      orientation && orientation > 1 && `Orientation ${orientation}`,
      orientation && orientation > 1 && width && height && `${width} × ${height} upright`,
      bitDepth && `${bitDepth} bit${bitDepth === 1 ? '' : 's'} per channel`,
      r.source.hasAlpha && 'Alpha channel',
      count > 1 && `${count} pages`,
      frames > 1 && `${frames} frames`,
      ...r.facts,
    ]
      .filter(Boolean)
      .join(' · ')
    const parts = r.parts.length ? r.parts : [{ label: format, bytes: r.source.bytes }]
    for (const [i, part] of parts.entries()) {
      const segment = add(el('strip'), 'span')
      segment.className = 'segment'
      segment.style.width = `${(100 * part.bytes) / file.size}%`
      const item = add(el('legend'), 'span', `${part.label} · ${bytes(part.bytes)}`)
      item.tabIndex = 0
      item.onfocus = () => segment.classList.add('lit')
      item.onblur = () => segment.classList.remove('lit')
      item.dataset.index = String(i)
    }
    const credit = selected && document.getElementById(`source-${selected.dataset.id}`)
    el('credit').hidden = !credit
    if (credit)
      el('credit')
        .querySelector('p')
        ?.replaceChildren(...Array.from(credit.childNodes, (n) => n.cloneNode(true)))
    el('pages').hidden = count < 2
    if (count > 1 && pages.length !== count) {
      pages.replaceChildren()
      for (let n = 0; n < count; n++) pages.add(new Option(String(n + 1), String(n)))
      choice.frame = 1
      pages.value = '1'
      code()
    }
    for (const out of r.outputs) {
      const row = add(el('outputs'), 'section')
      add(row, 'strong', `${out.width} × ${out.height}`)
      add(row, 'span', bytes(out.blob.size))
      const link = document.createElement('a')
      link.href = url(out.blob)
      link.download = `${out.name}.${choice.format}`
      link.textContent = `Download ${out.name}`
      row.append(link)
      if (out.changes.length) add(row, 'p', out.changes.join(' '))
    }
    const bound = r.required
    el('plan').textContent =
      (bound !== undefined
        ? `Upper bound for the largest copy is ${bytes(bound)}. `
        : 'No known upper bound for the largest copy. ') +
      (choice.limit ? `Limit of ${choice.limit} MiB per conversion. ` : 'No memory limit set. ') +
      r.path
    for (const tier of [128, 256, 512]) {
      const row = add(el('bars'), 'div')
      add(row, 'span', `${tier} MiB`)
      const track = add(row, 'div')
      track.className = 'track'
      if (bound !== undefined) {
        const fill = add(track, 'div')
        fill.className = 'fill'
        fill.style.width = `${Math.min(100, (bound / (tier * 1024 ** 2)) * 100)}%`
      }
      add(row, 'span', bound === undefined ? 'Unknown' : bound > tier * 1024 ** 2 ? 'Over' : 'Fits')
    }
    reserveSpace(false)
    if (first) {
      el('heading').focus({ preventScroll: true })
      window.scrollTo({ top: 0, behavior: 'instant' })
    }
  }
  function working(message: string) {
    gallery.hidden = el('intro').hidden = gate.hidden = true
    progress.hidden = false
    el('status').textContent = message
    report.setAttribute('aria-busy', 'true')
  }
  function run(first: boolean) {
    const file = source
    if (!file) return
    working('Reading the file')
    const worker = new Worker(new URL('./entry.ts', import.meta.url), { type: 'module' })
    active = worker
    worker.onerror = () => {
      if (active === worker)
        failure('The image reader stopped. Try a smaller picture or reload the page.')
    }
    worker.onmessage = (event: MessageEvent<Reply>) => {
      if (!isDedicatedWorkerMessage(event)) return
      const { data } = event
      if (worker !== active) return
      if ('stage' in data) {
        working(data.stage)
        return
      }
      worker.terminate()
      active = undefined
      progress.hidden = true
      if ('consent' in data) {
        gate.hidden = false
        gate.querySelector('h2')?.focus()
      } else if ('error' in data) failure(`Could not make these copies. ${data.error}`)
      else paint(data.report, file, first)
    }
    worker.postMessage({ file, settings: choice } satisfies RequestData)
  }
  el('allow').onclick = () => {
    choice.heic = true
    code()
    run(true)
  }
  controls.oninput = () => {
    if (!source) return
    reserveSpace(true)
    stop()
    const form = new FormData(controls)
    const format = form.get('format')
    choice = {
      format: format === 'avif' || format === 'jpeg' ? format : 'webp',
      quality: Number(form.get('quality')),
      limit: Number(form.get('limit')),
      metadata: form.get('metadata') === 'basic' ? 'basic' : 'none',
      heic: choice.heic,
      ...(pages.length ? { frame: Number(pages.value) } : {}),
    }
    el('quality').textContent = String(choice.quality)
    code()
    working('Updating copies')
    timer = window.setTimeout(() => run(false), 300)
  }
  function choose(files: FileList | null) {
    selected = undefined
    reset()
    const file = files?.[0]
    if (!file || files?.length !== 1) return failure('Choose one picture from your device.')
    if (!file.size || file.size > maxFile) return failure('Choose a nonempty file up to 32 MiB.')
    source = file
    use.hidden = true
    run(true)
  }
  pick.onchange = () => {
    choose(pick.files)
    pick.value = ''
  }
  drop.hidden = false
  drop.ondragover = (e) => {
    e.preventDefault()
    drop.classList.add('over')
  }
  drop.ondragleave = () => drop.classList.remove('over')
  drop.ondrop = (e) => {
    e.preventDefault()
    drop.classList.remove('over')
    choose(e.dataTransfer?.files ?? null)
  }
  for (const button of gallery.querySelectorAll<HTMLButtonElement>('button')) {
    button.disabled = false
    button.onclick = async () => {
      reset()
      selected = button
      const { url, name, type, bytes } = button.dataset
      if (!url || !name || !type) return
      const controller = new AbortController()
      loading = controller
      working('Opening example')
      use.hidden = true
      window.scrollTo({ top: 0, behavior: 'instant' })
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          redirect: 'error',
          mode: 'same-origin',
        })
        if (!res.ok || !res.body) throw Error()
        const reader = res.body.getReader()
        const parts: Blob[] = []
        let size = 0
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          size += value.length
          if (size > Number(bytes) || size > maxFile) throw Error()
          parts.push(new Blob([Uint8Array.from(value)]))
        }
        if (size !== Number(bytes)) throw Error()
        if (loading !== controller) return
        source = new File(parts, name, { type })
        run(true)
      } catch {
        if (loading === controller)
          failure('Could not open this example. Try again or choose a local picture.')
      }
    }
  }
}
