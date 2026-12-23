import { Client } from '../app/client.ts'
import { button, byId, h } from '../app/dom.ts'
import { chosen } from '../app/files.ts'
import type { Area, LocalFile } from '../app/protocol.ts'
import {
  comparisonCode,
  draw,
  element,
  input,
  mark,
  readBox,
  selector,
  viewCode,
} from './controls.ts'
import { startCopies } from './copies.ts'
import { explainError } from './errors.ts'
import { receivePair } from './pair.ts'
import { centered, clear, showChanges, showPhoto } from './panels.ts'
import type { Address, PictureCalls } from './work.ts'

export function start() {
  const view = element('main').dataset.mode === 'view'
  const controls = byId('controls', HTMLFieldSetElement)
  const copies = element('main').dataset.mode === 'copies'
  const mode = view || copies ? undefined : byId('mode', HTMLSelectElement)
  const progress = document.querySelector('progress')
  const answer = element('answer')
  const technical = byId('technical', HTMLDetailsElement)
  const retry = element('without')
  const run = element('run')
  const files = input('files')
  const addresses = element('addresses')
  const message = element('message')
  const missed = element('missed-drop')
  element('main').addEventListener('drop', () => {
    if (controls.disabled)
      missed.textContent =
        'The new files were skipped. Drop again after this finishes or choose Stop.'
  })
  const say = (text: string) => {
    message.textContent = text
  }
  let worker: Client | undefined
  let loading: AbortController | undefined
  let selections: (() => Address)[] = []
  let reading: string | undefined
  let pending: File | undefined
  let ignore: Area[] = []
  let submit: (area: Area) => void = () => {}
  let canRun = false
  let size = { width: 0, height: 0 }

  // A pair of large photos takes half a minute, so count the seconds. A screen reader skips them.
  let clock = 0
  function busy(value: boolean) {
    const from = Date.now()
    clearInterval(clock)
    const passed = element('seconds')
    passed.textContent = ''
    if (value)
      clock = window.setInterval(() => {
        passed.textContent = `${Math.round((Date.now() - from) / 1000)} s`
      }, 1000)
    controls.disabled = value
    answer.inert = value
    element('stop').hidden = !value
    if (progress) progress.hidden = !value
  }
  let dispose = () => {}
  function stop() {
    dispose()
    loading?.abort()
    worker?.close()
    worker = undefined
    clear()
    run.hidden = !canRun
    retry.hidden = true
    busy(false)
    missed.textContent = ''
    say('Stopped. Choose a file or try the sample again.')
    element('choose').focus({ preventScroll: true })
  }
  function problem(error: unknown) {
    dispose()
    clear()
    const text = error instanceof Error ? error.message : String(error)
    const explanation = explainError(text, reading)
    say(explanation.message)
    element('original').textContent = text
    technical.hidden = false
    run.hidden = !canRun
    message.className = 'problem'
    retry.hidden = view || !explanation.retry
  }
  async function job(task: (client: Client, signal: AbortSignal) => Promise<void>, keep = false) {
    if (controls.disabled) return
    const focused = document.activeElement
    if (!keep) {
      dispose()
      submit = () => {}
      // Comparisons hold no open file. Keep the loaded readers when a tolerance changes.
      if (view) {
        worker?.close()
        worker = undefined
      }
      clear()
    }
    run.hidden = true
    retry.hidden = true
    technical.hidden = true
    technical.open = false
    reading = undefined
    message.className = ''
    missed.textContent = ''
    busy(true)
    const previous = message.textContent
    say(copies && keep ? 'Reading the matching area…' : 'Opening pictures…')
    loading = new AbortController()
    const { signal } = loading
    try {
      worker ??= new Client()
      await task(worker, signal)
      if (copies && keep && !signal.aborted) say(previous ?? '')
    } catch (e) {
      if (!signal.aborted) {
        worker?.close()
        worker = undefined
        problem(e)
      }
    } finally {
      if (!signal.aborted) {
        busy(false)
        if (document.activeElement === document.body && focused instanceof HTMLElement)
          focused.focus({ preventScroll: true })
      }
    }
  }

  if (copies) {
    element('stop').onclick = stop
    dispose = startCopies(job, say, (ready) => {
      canRun = ready
    })
    return
  }

  async function overview(client: Client, address: Address) {
    const model = byId('model', HTMLSelectElement).value
    const { image, side, notes, pageWidth } = await client.call(
      'overview',
      { address, model },
      { part: say },
    )
    size = image.region
    async function zoom(request: PictureCalls['detail']['ask']) {
      say('Reading the selected part…')
      const detail = await client.call('detail', request)
      clear()
      const left = showPhoto(image, false)
      const right = showPhoto(detail.image, true)
      if (detail.box) mark(left.frame, detail.box)
      draw(left.frame, (start, end, click) => void job(() => zoom({ start, end, click }), true))
      element('summary').append(
        h('strong', {}, `${image.width} × ${image.height} pixels for the model`),
        h('p', {}, image.hidden),
        ...notes.map((note) => h('p', {}, note)),
        ...(detail.notes ?? []).map((note) => h('p', {}, `Detail at the larger scale. ${note}`)),
      )
      element('places').append(
        h(
          'p',
          {},
          `Enter file pixels. X and Y start at zero. A drag larger than ${side} × ${side} shows the center at full resolution.`,
        ),
      )
      viewCode(
        address,
        model,
        detail.image.region,
        left.filename,
        right.filename,
        pageWidth,
        detail.draw,
      )
      answer.hidden = false
      say(`Showing detail at X ${detail.image.region.x}, Y ${detail.image.region.y}.`)
    }
    submit = (area) => {
      if (Math.max(area.width, area.height) > side)
        return say(`Choose up to ${side} × ${side} pixels for full detail.`)
      void job(() => zoom({ area }), true)
    }
    await zoom({
      area: centered({ x: size.width / 2, y: size.height / 2 }, size.width, size.height),
    })
  }

  async function render(client: Client) {
    const first = selections[0]?.()
    if (!first) throw new Error('Choose a file first.')
    if (view) return overview(client, first)
    const after = selections[1]?.()
    if (!after) throw new Error('Choose two pictures.')
    if (
      first.file === after.file &&
      first.page === after.page &&
      first.frame === after.frame &&
      first.dataset === after.dataset
    )
      throw new Error('Choose two different pictures in this file.')
    const fixed = mode?.value === 'fixed'
    if (fixed && !(input('tolerance').valueAsNumber >= 0))
      throw new Error('Enter a tolerance of zero or more.')
    const request: PictureCalls['changes']['ask'] = {
      before: first,
      after,
      options: {
        ...(input('align').checked ? { align: 'auto' } : {}),
        ...(fixed
          ? { tolerance: input('tolerance').valueAsNumber }
          : mode?.value === 'exact'
            ? { tolerance: 0 }
            : {}),
        ...(ignore.length ? { ignore } : {}),
      },
    }
    const result = await client.call('changes', request, { part: say })
    const whole = result.rows[0]
    if (!whole) throw new Error('The pictures have no pixels in common.')
    size = whole
    submit = (area) => {
      if (ignore.length === 128)
        return say('Restore an area before skipping another. The limit is 128.')
      ignore.push(area)
      void job(render)
    }
    showChanges(result, ignore, submit, (i) => {
      ignore.splice(i, 1)
      void job(render)
    })
    for (const note of new Set(result.notes)) element('summary').append(h('p', {}, note))
    comparisonCode(request, result.drawing)
    answer.hidden = false
    say(
      request.options.align
        ? whole.variant
          ? 'The pictures appear to be different versions. Check the alignment and the comparison report.'
          : 'Pictures lined up. Only the overlap counts.'
        : 'Compared without automatic alignment.',
    )
  }
  if (!view)
    receivePair((a, b) =>
      open(async () => [a, b].map(({ file }) => ({ name: file.name, input: file })), [a, b]),
    )
  function open(get: (signal: AbortSignal) => Promise<readonly LocalFile[]>, pair?: Address[]) {
    void job(async (client, signal) => {
      canRun = false
      selections = []
      ignore = []
      addresses.replaceChildren()
      run.hidden = true
      const selected = await get(signal)
      if (!selected.length || selected.length > (view ? 1 : 2))
        throw new Error(view ? 'Choose one file.' : 'Choose one or two files.')
      const first = selected[0]?.input
      if (!first) throw new Error('No file selected.')
      const second = selected[1]?.input
      const read = async (file: File) => {
        reading = file.name
        say(`Reading ${reading}…`)
        const info = await client.call('pictures', file)
        reading = undefined
        return info
      }
      const info = await read(first)
      const other = second ? await read(second) : info
      pending = undefined
      selections.push(selector(first, info, view ? 'File' : 'Before', false, pair?.[0]))
      if (!view && !second && info.choices.length < 2 && info.pages <= 1) {
        pending = first
        addresses.append(button('Choose a second file', () => files.click()))
        say('Choose or drop the second file to compare it with this one.')
        return
      }
      if (!view) selections.push(selector(second ?? first, other, 'After', !second, pair?.[1]))
      canRun = true
      await render(client)
    })
  }
  const local = (list: File[]) => {
    const pair = pending && list.length === 1 ? [pending, ...list] : list
    pending = undefined
    open(async () => {
      if (pair.length === 2 && pair[0]?.name === pair[1]?.name)
        throw new Error('Use distinct names so the command can open both files.')
      return chosen(pair)
    })
  }
  element('choose').onclick = () => {
    pending = undefined
    files.click()
  }
  files.onchange = () => {
    const list = Array.from(files.files ?? [])
    files.value = ''
    if (list.length) local(list)
  }
  const drop = element('drop')
  const main = element('main')
  main.ondragover = (e) => {
    e.preventDefault()
    drop.classList.add('active')
  }
  main.ondragleave = () => drop.classList.remove('active')
  main.ondrop = (e) => {
    e.preventDefault()
    drop.classList.remove('active')
    if (controls.disabled) return
    const list = Array.from(e.dataTransfer?.files ?? [])
    local(list)
  }
  function sample(names: string[]) {
    pending = undefined
    if (mode) {
      mode.value = 'auto'
      element('fixed').hidden = true
      input('tolerance').value = '0'
      input('align').checked = true
    }
    open((signal) =>
      Promise.all(
        names.map(async (file) => {
          const response = await fetch(`/demo-data/app/${file}`, { credentials: 'omit', signal })
          if (!response.ok) throw new Error('The sample could not be loaded. Try again.')
          return { name: file, input: new File([await response.blob()], file) }
        }),
      ),
    )
  }
  element('sample').onclick = () => sample(view ? ['harbor.png'] : ['before.png', 'after.png'])
  if (mode) element('jpeg').onclick = () => sample(['before.png', 'after-small.jpg'])
  controls.onchange = (e) => {
    if (mode && e.target === mode) element('fixed').hidden = mode.value !== 'fixed'
    if (e.target === files || !canRun) return
    if (e.target !== mode && e.target !== document.getElementById('tolerance')) ignore = []
    void job(render)
  }
  run.onclick = () => void job(render)
  element('stop').onclick = stop
  retry.onclick = () => {
    input('align').checked = false
    ignore = []
    void job(render)
  }
  element('box').onsubmit = (e) => {
    e.preventDefault()
    const area = readBox()
    if (area.x + area.width > size.width || area.y + area.height > size.height) {
      say(`Keep the rectangle inside ${size.width} × ${size.height} pixels.`)
      return
    }
    submit(area)
  }
}
