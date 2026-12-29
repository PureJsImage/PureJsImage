import { isDedicatedWorkerMessage } from '../worker-message.ts'
import type { Reply, Report, RequestData } from './library.ts'
import { defaults, type Host, hosts, maxFile, type Settings } from './settings.ts'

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
function size(n: number) {
  return n >= 1000000
    ? `${Number((n / 1000000).toFixed(2))} MB`
    : `${Number((n / 1000).toFixed(n < 10000 ? 1 : 0))} kB`
}
function address(id?: string) {
  const url = new URL(location.href)
  if (id) url.searchParams.set('example', id)
  else url.searchParams.delete('example')
  if (url.href !== location.href) history.pushState(null, '', url)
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
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const share = el('share')
  share.hidden = false
  share.onclick = async () => {
    const link = new URL('/image-upload-test/', location.origin)
    if (selected?.dataset.id && gallery.hidden && source)
      link.searchParams.set('example', selected.dataset.id)
    try {
      await navigator.clipboard.writeText(link.href)
      el('shareNote').textContent = 'Page link copied. Your local picture stays here.'
    } catch {
      el('shareNote').textContent = link.href
    }
  }
  let recovering = false
  let refusal = ''
  let render: typeof import('./program.ts').highlighted | undefined
  const initial = el('snippet').innerHTML
  async function code() {
    const note = el('targetNote')
    const tooLarge = host === 'Lambda' && source && source.size > 3000000
    note.hidden = !tooLarge && !refusal
    note.textContent = tooLarge
      ? 'This file exceeds the sample Lambda event limit. Try a smaller file.'
      : refusal

    if (!render && host === 'Browser' && !source) el('snippet').innerHTML = initial
    else {
      if (!render) {
        el('copy').hidden = true
        try {
          render = (await import('./program.ts')).highlighted
        } catch {
          el('snippet').textContent = 'Could not load the code. Reload the page to try again.'
          return
        }
        el('copy').hidden = false
      }
      el('snippet').innerHTML = render(choice, host)
    }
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
    refusal = ''
    recovering = false
    el('shareNote').textContent = ''
    el('resultStatus').textContent = ''
    reduced.onchange = null
    active?.terminate()
    active = undefined
    loading?.abort()
    loading = undefined
    for (const address of urls.splice(0)) URL.revokeObjectURL(address)
    for (const id of [
      'before',
      'after',
      'outputs',
      'bars',
      'strip',
      'legend',
      'embedded',
      'kept',
      'lost',
      'exact',
      'checks',
    ])
      el(id).replaceChildren()
    el('more').hidden = false
    el('inside').hidden = false
    el('recover').hidden = true
    el('checked').hidden = true
    el('written').hidden = true
    el('written').textContent = ''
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
    address()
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
  function show(target: string | HTMLElement, blob: Blob, alt: string) {
    const media = blob.type === 'video/mp4' ? document.createElement('video') : new Image()
    if (media instanceof HTMLVideoElement) {
      media.controls = true
      media.muted = true
      media.playsInline = true
      media.setAttribute('aria-label', alt)
    } else media.alt = alt
    media.src = url(blob)
    const container = typeof target === 'string' ? el(target) : target
    container.append(media)
  }
  function reveal(file: File, button: HTMLElement) {
    const reader = new Worker(new URL('./entry.ts', import.meta.url), { type: 'module' })
    active = reader
    reader.onmessage = (event: MessageEvent<unknown>) => {
      if (reader !== active || !isDedicatedWorkerMessage(event)) return
      const v = event.data
      reader.terminate()
      active = undefined
      button.textContent =
        v && typeof v === 'object' && 'point' in v && typeof v.point === 'string'
          ? v.point
          : 'Position unavailable'
      button.onclick = null
    }
    reader.postMessage({ reveal: file })
  }
  function square(target: string, value: number, scale: number) {
    const group = add(el(target), 'div')
    group.className = 'square'
    const block = add(group, 'div')
    block.style.width = `${Math.sqrt(value / scale) * 100}%`
    add(group, 'strong', size(value))
  }
  function paint(r: Report, file: File, first: boolean) {
    if (!pages) return
    const announcedPreview = el('inside').hidden
    if (announcedPreview) {
      el('more').hidden = false
      el('inside').hidden = false
      el('before').replaceChildren()
      el('after').replaceChildren()
      for (const address of urls.splice(0)) URL.revokeObjectURL(address)
      first = false
    }
    refusal = r.refused
      ? `This program will stop for this file. ${r.refused} ${choice.limit ? r.reason : ''}`
      : ''
    choice.svg = r.svg
    choice.format = r.format
    const select = controls?.querySelector('select')
    if (select) select.value = choice.format
    code()
    report.hidden = settings.hidden = use.hidden = false
    gate.hidden = progress.hidden = true
    report.removeAttribute('aria-busy')
    const label = selected?.querySelector('strong')?.textContent ?? file.name
    const count = r.source.pages ?? 1
    const pageLabel = count > 1 ? ` · Page ${(choice.frame ?? 1) + 1}` : ''
    const {
      declared,
      stored,
      width,
      height,
      orientation,
      bitDepth,
      frames,
      color,
      metadata,
      pictures,
      unchecked,
    } = r.source
    const format = r.svg
      ? 'SVG'
      : r.source.format === 'webp'
        ? 'WebP'
        : r.source.mimeType === 'image/heic'
          ? 'HEIC'
          : r.source.format.toUpperCase()
    const name = { webp: 'WebP', jpeg: 'JPEG', avif: 'AVIF' }[choice.format]
    const last = r.outputs.at(-1)
    const turned = orientation && orientation > 1
    const before = turned
      ? orientation >= 5
        ? ', on its side'
        : ', rotated'
      : r.mode === 'gps'
        ? ', with GPS'
        : ''
    const after = turned ? ', upright' : r.mode === 'extra' ? ', main picture' : ''
    const dropped = r.cameraTagsRemoved
    el('heading').textContent = label
    el('answer').textContent =
      `${format}, ${size(file.size)}${before} → ${last ? `${name}, ${size(last.blob.size)}${after}${dropped ? ', no camera tags' : ''}` : 'No copy'}`
    el('finding').textContent = r.recover
      ? `${r.refused} ${r.message}`
      : r.refused && !r.comparison
        ? r.refused
        : r.message
    el('recover').hidden = !r.recover
    el('pair').hidden = !last

    el('step').textContent =
      r.mode === 'drawing'
        ? 'SVG drawing'
        : r.mode === 'extra'
          ? 'Also inside this file'
          : r.mode === 'browser'
            ? 'What <img> shows'
            : 'A simple upload handler'
    el('method').textContent = r.label
    el('afterTitle').textContent = last
      ? r.precise
        ? '16-bit PNG for editing'
        : `Your ${name} · ${last.width} × ${last.height}${pageLabel}`
      : 'No output'
    const slider = document.querySelector<HTMLInputElement>('#slider')
    const pair = el('pair')
    pair.classList.toggle('split', !!r.divider)
    pair.classList.toggle('clear', !!r.transparent)
    pair.classList.toggle('zoom', r.mode === 'detail')
    if (slider) {
      slider.hidden = !r.divider
      slider.value = '50'
      const divide = () => {
        slider.setAttribute(
          'aria-valuetext',
          `${slider.value}% left picture, ${100 - slider.valueAsNumber}% right picture`,
        )
        pair.style.setProperty('--divide', `${slider.value}%`)
      }
      slider.oninput = divide
      divide()
    }
    const full = width && height ? width * height * 4 : 0
    const measure =
      r.mode === 'memory' ? r.required : r.mode === 'file' ? last?.blob.size : undefined
    if (measure && last) {
      const n = r.mode === 'memory' ? full : file.size
      square('before', n, Math.max(n, measure))
      square('after', measure, Math.max(n, measure))
      el('afterTitle').textContent =
        r.mode === 'memory' ? 'This conversion, at most' : `Your ${name} file`
    } else {
      if (last)
        show(
          'after',
          r.alternate ?? r.still ?? last.blob,
          r.precise
            ? '16-bit PNG for editing'
            : `${label}, ${name} web copy, ${last.width} by ${last.height} pixels`,
        )
      else add(el('after'), 'p', r.comparison ? r.refused : 'No copy was saved.')
      if (r.comparison) show('before', r.comparison, r.label || 'Browser preview')
      else if (r.signature) {
        const hex = add(el('before'), 'div')
        hex.className = 'signature'
        add(hex, 'strong', 'JPEG starts with')
        add(hex, 'code', 'FF D8 FF')
        add(hex, 'strong', 'This file starts with')
        const grid = add(hex, 'div')
        for (const letters of [false, true])
          for (const [i, b] of r.signature.entries()) {
            add(
              grid,
              i < 4 || i >= 8 ? 'mark' : 'span',
              letters
                ? b >= 32 && b <= 126
                  ? String.fromCharCode(b)
                  : '·'
                : b.toString(16).toUpperCase().padStart(2, '0'),
            )
          }
      } else if (r.mode === 'memory') square('before', full, full)
      else if (r.mode === 'browser') {
        const frame = add(el('before'), 'p', `This browser cannot show a ${format} file.`)
        frame.className = 'missing'
      } else add(el('before'), 'p', 'No comparison available.')
    }
    const detail = r.outputs[0]
    if (r.mode === 'detail' && r.jpegBytes && detail) {
      el('method').textContent = `JPEG · ${size(r.jpegBytes)}`
      el('afterTitle').textContent = `Your ${name} · ${size(detail.blob.size)}`
      add(el('exact'), 'li', `JPEG comparison · ${bytes(r.jpegBytes)}`)
    }
    if (r.tags) {
      const flag = add(el('before'), 'div')
      flag.className = 'badge'
      if (selected) flag.textContent = r.tags.join(' · ')
      else {
        add(flag, 'span', 'This photo says where it was taken')
        const b = add(flag, 'button', 'Show the position')
        b.setAttribute('aria-live', 'polite')
        b.onclick = () => reveal(file, b)
      }
      if (dropped) add(el('after'), 'div', 'No camera tags').className = 'badge'
      else if (r.checks?.some((c) => c.name === 'metadata' && c.actual === 'basic'))
        add(el('after'), 'div', 'No GPS tags').className = 'badge'
    }
    el('checked').hidden = !r.checks?.length
    const summary = el('checked').querySelector('summary')
    if (r.checks && summary) {
      const labels = r.checks.map((check) => {
        const label =
          check.name === 'decodes'
            ? 'all rows decode'
            : check.name === 'metadata' && check.actual === 'none'
              ? 'no camera tags'
              : check.name
        return label
      })
      summary.textContent = `Checked: ${labels.join(', ')}`
    }
    el('written').hidden = !r.written
    el('written').textContent = r.written?.length
      ? `Saved fields · ${r.written.join(' · ')}`
      : 'No basic fields were saved.'
    el('widthNote').textContent =
      last && width < 1600 ? `The picture is ${width} pixels wide, so there is no larger copy.` : ''
    if (r.precise && last) {
      const recipe = add(el('exact'), 'li', 'Editing copy · ')
      add(
        recipe,
        'code',
        `await convert(input, { format: 'png', width: ${last.width}, height: ${last.height} })`,
      )
      const save = document.createElement('a')
      save.href = url(r.precise)
      save.download = 'editing.png'
      save.textContent = 'Download 16-bit PNG'
      el('finding').append(' ', save)
    }
    for (const item of r.embedded) {
      const figure = add(el('embedded'), 'div')
      show(figure, item.blob, item.label)
      add(figure, 'span', item.label)
    }
    el('summary').hidden = !last
    if (last) {
      const changes = Array.from(new Set(r.outputs.flatMap((o) => o.changes)))
      const lost = new Set(r.losses)
      add(
        el('kept'),
        'li',
        count > 1
          ? `Page ${(choice.frame ?? 1) + 1}`
          : r.keepsAnimation
            ? 'Animation'
            : turned
              ? 'Upright picture'
              : 'Main picture',
      )
      if (r.transparent) add(el('kept'), 'li', 'Transparency')
      if (!lost.size) lost.add('No additional loss reported')
      for (const item of lost) add(el('lost'), 'li', item)
      for (const change of changes) add(el('exact'), 'li', change)
    }
    add(el('exact'), 'li', `Original · ${bytes(file.size)}`)
    el('facts').textContent = [
      format,
      declared?.mimeTypeMatches === false && `Declared ${declared.mimeType}`,
      declared?.nameMatches === false && 'The file name does not match the format',
      !r.svg && stored ? `${stored.width} × ${stored.height} stored` : `${width} × ${height}`,
      color?.model?.toUpperCase(),
      color?.profile,
      color?.hdr && `HDR ${color.hdr}`,
      ...metadata.map((tag) => (tag === 'position' ? 'Position' : tag.toUpperCase())),
      pictures.length > 1 && `${pictures.length + (r.source.morePictures ?? 0)} pictures`,
      ...(r.source.parts ?? []),
      ...(unchecked?.map((label) => `Not checked · ${label}`) ?? []),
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
    const parts = r.parts
    el('strip').hidden = !parts.length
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
    const max = Math.max(...r.outputs.map((o) => Math.max(o.width, o.height)))
    for (const out of r.outputs) {
      for (const check of out.checks)
        add(
          el('checks'),
          'li',
          `${out.name} · ${check.name} · ${typeof check.actual === 'object' ? JSON.stringify(check.actual) : String(check.actual)}`,
        )
      const row = add(el('outputs'), 'section')
      const preview = add(row, 'div')
      const image = new Image()
      image.alt = `${label}, ${out.name} ${name} copy, ${out.width} by ${out.height} pixels`
      const download = url(out.blob)
      if (r.still) {
        image.dataset.still = url(r.still)
        image.dataset.animated = download
      }
      image.src = reduced.matches && image.dataset.still ? image.dataset.still : download
      image.style.width = `${(out.width / max) * 100}%`
      preview.append(image)
      add(row, 'strong', `${out.width} × ${out.height} · ${size(out.blob.size)}`)
      add(el('exact'), 'li', `${out.name} · ${bytes(out.blob.size)}`)
      const link = document.createElement('a')
      link.href = download
      link.download = `${out.name}.${choice.format}`
      link.textContent = `Download ${out.name}`
      row.append(link)
    }
    reduced.onchange = () => {
      for (const img of el('outputs').querySelectorAll<HTMLImageElement>('img[data-still]')) {
        const address = reduced.matches ? img.dataset.still : img.dataset.animated
        if (address) img.src = address
      }
    }
    const bound = r.required
    el('boundNote').hidden = bound === undefined
    el('plan').textContent =
      bound === undefined
        ? r.reason
        : `Upper bound for all copies · ${bytes(bound)}${choice.limit ? ` · ${choice.limit}\u00a0MiB limit` : ''}`
    if (bound !== undefined) {
      const bar = (label: string, n: number) => {
        const row = add(el('bars'), 'div')
        add(row, 'span', label)
        const track = add(row, 'div')
        track.className = 'track'
        const fill = add(track, 'div')
        fill.className = 'fill'
        fill.style.width = `${(100 * n) / Math.max(full, bound)}%`
        add(row, 'strong', size(n))
      }
      if (full) bar('All pixels in memory', full)
      bar('All copies, at most', bound)
      for (const mb of [128, 256, 512]) {
        const row = add(el('bars'), 'section')
        const available = mb * 1000000 - bound
        add(row, 'strong', `${mb === 128 ? 'Worker' : 'Lambda'} · ${mb} MB`)
        add(row, 'span', available >= 0 ? `${size(available)} left` : `${size(-available)} over`)
      }
    }
    if (first || announcedPreview || r.refused || recovering)
      el('resultStatus').textContent =
        r.refused ?? `${el('answer').textContent}. ${r.outputs.length} downloads ready.`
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
    const worker = active ?? new Worker(new URL('./entry.ts', import.meta.url), { type: 'module' })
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
        if (!el('inside').hidden) working(data.stage)
        return
      }
      progress.hidden = true
      if ('poster' in data) {
        el('pair').hidden = false
        el('heading').textContent = selected?.querySelector('strong')?.textContent ?? file.name
        el('answer').textContent = `PNG, ${size(file.size)}, ${data.frames} frames`
        el('step').textContent = 'A simple upload handler'
        el('method').textContent = 'Poster only'
        el('afterTitle').textContent = 'First frame'
        el('finding').textContent = 'Making and checking the animated copies…'

        el('inside').hidden = true
        el('more').hidden = true
        el('pair').className = 'pair'
        el('slider').hidden = true
        show('before', data.poster, 'Still poster')
        show('after', data.frame, 'First animation frame')
        report.removeAttribute('aria-busy')
        report.hidden = false
        el('heading').focus({ preventScroll: true })
        return
      }
      if ('consent' in data) {
        const photo = document.querySelector<HTMLImageElement>('#heicPreview')
        if (photo) {
          photo.hidden = selected?.dataset.id !== 'heic'
          if (!photo.hidden) photo.src = '/demo-data/upload/thumbs/heic.webp'
        }
        gate.hidden = false
        gate.querySelector('h2')?.focus()
        return
      }
      worker.terminate()
      active = undefined
      if ('error' in data) failure(data.error)
      else paint(data.report, file, first)
    }
    worker.postMessage({ file, settings: choice, first } satisfies RequestData)
  }
  el('allow').onclick = () => {
    choice.heic = true
    code()
    run(true)
  }
  el('recover').onclick = () => {
    stop()
    recovering = true
    choice.partial = true
    use.hidden = true
    run(false)
    el('heading').focus()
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
      svg: !!choice.svg,
      partial: !!choice.partial,
      ...(pages.length ? { frame: Number(pages.value) } : {}),
    }
    el('quality').textContent = String(choice.quality)
    code()
    working('Updating copies')
    timer = window.setTimeout(() => run(false), 300)
  }
  function choose(files: FileList | null) {
    address()
    selected = undefined
    ready?.terminate()
    ready = undefined
    reset()
    const file = files?.[0]
    if (!file || files?.length !== 1) return failure('Choose one picture from your device.')
    if (file.size > maxFile) return failure('Choose a picture up to 32 MiB.')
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
  let ready: Worker | undefined
  for (const button of gallery.querySelectorAll<HTMLButtonElement>('button')) {
    const warm = () => {
      if (button.dataset.format === 'heif' || gallery.hidden) return
      ready ??= new Worker(new URL('./entry.ts', import.meta.url), { type: 'module' })
      ready.postMessage({ warm: button.dataset.format })
    }
    button.onpointerenter = button.onfocus = warm
    button.disabled = false
    button.onclick = async () => {
      reset()
      selected = button
      address(button.dataset.id)
      const { url, name, type, bytes } = button.dataset
      if (!url || !name || !type) return
      const controller = new AbortController()
      loading = controller
      working('Opening example')
      active = ready ?? new Worker(new URL('./entry.ts', import.meta.url), { type: 'module' })
      ready = undefined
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
  function follow() {
    const id = new URL(location.href).searchParams.get('example')
    const button = Array.from(gallery.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.dataset.id === id,
    )
    if (button) button.click()
    else {
      selected = undefined
      reset()
    }
  }
  window.addEventListener('popstate', follow)
  follow()
}
