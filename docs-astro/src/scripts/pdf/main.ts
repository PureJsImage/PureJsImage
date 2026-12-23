// The page side of the PDF tool. A worker reads the file, so the page stays quick.
import { Client } from '../app/client.ts'
import { button, byId, h } from '../app/dom.ts'
import { mark, quote } from '../pictures/controls.ts'
import type { Box } from './find.ts'
import { explainPdf, plainNote } from './notes.ts'
import type { PaperCalls } from './paper.ts'

type Found = PaperCalls['searchPaper']['give'] & { readonly query: string }
type Text = PaperCalls['readPaper']['give']

const zooms = [1, 1.5, 2, 3, 4] as const
/** About 40 MB of pixels on the page. A larger zoom shows the same pixels larger. */
const mostPixels = 10_000_000
const mostWidth = 10_000

const count = (n: number, one: string, more = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`
const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function start() {
  const element = (id: string) => byId(id, HTMLElement)
  const files = byId('files', HTMLInputElement)
  const drop = element('drop')
  const message = element('message')
  const technical = byId('technical', HTMLDetailsElement)
  const viewer = element('viewer')
  const stage = element('stage')
  const sheet = element('sheet')
  const canvas = byId('canvas', HTMLCanvasElement)
  const number = byId('number', HTMLInputElement)
  const previous = byId('previous', HTMLButtonElement)
  const next = byId('next', HTMLButtonElement)
  const smaller = byId('smaller', HTMLButtonElement)
  const larger = byId('larger', HTMLButtonElement)
  const query = byId('phrase', HTMLInputElement)
  const hits = element('hits')
  const list = element('list')
  const copyText = byId('copy-text', HTMLButtonElement)
  const copyBoxes = byId('copy-boxes', HTMLButtonElement)
  const width = byId('width', HTMLInputElement)
  const saving = byId('save-button', HTMLButtonElement)
  const saved = element('saved')
  const copied = element('copied')

  let file: File | undefined
  let ready: Promise<Client> | undefined
  let worker: Client | undefined
  let pages: readonly { readonly width: number; readonly height: number }[] = []
  let page = 1
  let shown = 0
  let zoom = 0
  let text: Text | undefined
  let found: Found | undefined
  let active = -1
  let sample = new AbortController()
  let drawing = new AbortController()
  let searching = new AbortController()
  let exporting = new AbortController()

  const say = (words: string, problem = false) => {
    message.textContent = words
    message.className = problem ? 'problem' : ''
  }

  // Count the running jobs. The bar and the Stop button show while there is at least one.
  let running = 0
  let waiting = 0
  function busy(change: 1 | -1) {
    running += change
    clearTimeout(waiting)
    // A short job ends before a bar would help.
    waiting = window.setTimeout(
      () => {
        element('working').hidden = running === 0
      },
      running ? 250 : 0,
    )
  }
  async function job(task: () => Promise<void>, signal: AbortSignal, failed: (e: unknown) => void) {
    busy(1)
    try {
      await task()
    } catch (error) {
      if (!signal.aborted) failed(error)
    } finally {
      busy(-1)
    }
  }
  function problem(error: unknown, at?: number) {
    const original = textOf(error)
    say(explainPdf(original, file?.name ?? 'The file', at), true)
    element('original').textContent = original
    technical.hidden = false
  }

  function disconnect() {
    for (const work of [sample, drawing, searching, exporting]) work.abort()
    worker?.close()
    worker = undefined
    ready = undefined
  }
  /** The open file. After Stop the worker starts again and opens the file once more. */
  function connect() {
    ready ??= (async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const client = new Client()
      worker = client
      pages = (await client.call('openPaper', file)).pages
      return client
    })()
    return ready
  }

  function clearFound() {
    found = undefined
    active = -1
    hits.textContent = ''
    hits.className = ''
    list.replaceChildren()
    element('results').hidden = true
  }

  function open(input: File) {
    disconnect()
    clearFound()
    file = input
    pages = []
    page = 1
    shown = 0
    zoom = 0
    viewer.hidden = true
    technical.hidden = true
    technical.open = false
    query.value = ''
    drawing = new AbortController()
    const { signal } = drawing
    say(`Opening ${input.name}…`)
    void job(
      async () => {
        // PDF programs allow a few bytes before the header.
        const head = await input.slice(0, 1024).text()
        if (signal.aborted) return
        if (!input.size) throw new Error(`Choose another file. ${input.name} is empty.`)
        if (!head.includes('%PDF-'))
          throw new Error(
            `Choose a PDF. ${input.name} has another format. For a picture, use the image inspector.`,
          )
        await connect()
        if (signal.aborted) return
        if (!pages.length) throw new Error(`Choose another file. ${input.name} has no pages.`)
        viewer.hidden = false
        element('count').textContent = `of ${pages.length.toLocaleString('en-US')}`
        number.max = String(pages.length)
        show(1)
      },
      signal,
      (error) => {
        disconnect()
        problem(error)
      },
    )
  }

  /** Marks of the search on this page. The chosen one stands out. */
  function marks() {
    for (const old of sheet.querySelectorAll('.mark')) old.remove()
    let current: HTMLElement | undefined
    for (const [i, match] of (found?.matches ?? []).entries()) {
      if (match.page !== page) continue
      for (const box of match.boxes) {
        const made = mark(sheet, inside(box, match.size), i === active ? 'hit now' : 'hit')
        if (i === active) current ??= made
      }
    }
    for (const [i, item] of [...list.querySelectorAll('button')].entries())
      item.setAttribute('aria-current', String(i === active))
    current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function showText(words: Text | undefined, trouble?: string) {
    text = words
    const lines = words?.lines.map((line) => line.map(([word]) => word).join(' ')) ?? []
    const total = words?.lines.reduce((sum, line) => sum + line.length, 0) ?? 0
    element('words').textContent = lines.join('\n')
    element('words').hidden = !total
    copyText.disabled = !total
    copyBoxes.disabled = !total
    copied.textContent = total
      ? count(total, 'word')
      : (trouble ??
        (words
          ? 'This page has no text layer. It is probably a scan or a picture. To read it, save the PNG and open it in a text recognition (OCR) program.'
          : ''))
  }

  function show(wanted: number) {
    drawing.abort()
    drawing = new AbortController()
    const { signal } = drawing
    page = Math.max(1, Math.min(pages.length, wanted))
    const size = pages[page - 1]
    if (!size) return
    const at = page
    if (shown !== at) {
      stage.scrollTo(0, 0)
      canvas.width = 1
      canvas.height = 1
      canvas.setAttribute('aria-label', `Page ${at} has not been drawn yet`)
    }
    shown = at
    number.value = String(at)
    previous.disabled = at === 1
    next.disabled = at === pages.length
    const factor = zooms[zoom] ?? 1
    smaller.disabled = zoom === 0
    larger.disabled = zoom === zooms.length - 1
    element('zoom').textContent = factor === 1 ? 'Fit' : `${factor}×`
    stage.classList.toggle('zoomed', factor > 1)
    stage.tabIndex = factor > 1 ? 0 : -1
    sheet.style.width = `${100 * factor}%`
    sheet.style.aspectRatio = `${size.width} / ${size.height}`
    const tall = size.height / size.width
    const wide = Math.max(
      1,
      Math.floor(
        Math.min(
          stage.clientWidth * factor * devicePixelRatio,
          Math.sqrt(mostPixels / tall),
          mostWidth,
        ),
      ),
    )
    technical.hidden = true
    sheet.classList.add('stale')
    showText(undefined)
    saved.textContent = ''
    element('text-title').textContent = `Text of page ${at}`
    element('notes').replaceChildren()
    showCommands(at)
    say(`Drawing page ${at}…`)
    marks()
    const draw = async () => {
      const client = await connect()
      const drawn = await client.call('drawPaper', { page: at, width: wide }, { signal })
      if (signal.aborted) return drawn.bitmap.close()
      canvas.width = drawn.width
      canvas.height = drawn.height
      canvas.getContext('2d')?.drawImage(drawn.bitmap, 0, 0)
      drawn.bitmap.close()
      sheet.classList.remove('stale')
      canvas.setAttribute('aria-label', `Page ${at} of ${file?.name}`)
      showNotes(drawn)
      say(`Page ${at} of ${pages.length.toLocaleString('en-US')} in ${file?.name}.`)
    }
    const read = async () => {
      const client = await connect()
      const words = await client.call('readPaper', { page: at }, { signal })
      if (signal.aborted) return
      showText(words)
      for (const note of words.notes) addNote(`Text: ${note.replace(/^1 × /u, '')}`)
    }
    void job(draw, signal, (error) => {
      canvas.width = 1
      canvas.height = 1
      sheet.classList.remove('stale')
      canvas.setAttribute('aria-label', `Page ${at} could not be drawn`)
      problem(error, at)
    })
    void job(read, signal, (error) =>
      showText(undefined, `The words of page ${at} cannot be read. ${textOf(error)}`),
    )
  }

  function addNote(words: string, where?: Box) {
    const notes = element('notes')
    const item = h('li', {}, words)
    if (where) {
      const toggle = button('Show where', () => {
        const old = sheet.querySelector('.mark.place')
        old?.remove()
        for (const other of notes.querySelectorAll('button'))
          if (other !== toggle) other.setAttribute('aria-pressed', 'false')
        const on = toggle.getAttribute('aria-pressed') !== 'true'
        toggle.setAttribute('aria-pressed', String(on))
        if (on) mark(sheet, where, 'place').scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
      toggle.setAttribute('aria-pressed', 'false')
      item.append(' ', toggle)
    }
    notes.append(item)
  }
  function showNotes({ notes, width, height }: PaperCalls['drawPaper']['give']) {
    if (!notes.length) addNote('Nothing on this page was skipped or drawn with another font.')
    for (const note of notes) {
      const whole = note.box.width >= width && note.box.height >= height
      addNote(plainNote(note), whole ? undefined : inside(note.box, { width, height }))
    }
  }

  function showCommands(at: number) {
    const name = quote(`./${file?.name}`)
    element('command').textContent =
      `npx purejsimage view ${name} --page ${at}\nnpx purejsimage text ${name} --page ${at} --json`
  }

  function choose(i: number) {
    const match = found?.matches[i]
    if (!match) return
    active = i
    if (match.page === page) marks()
    else show(match.page)
  }

  function search() {
    const wanted = query.value.trim()
    if (!wanted) {
      clearFound()
      marks()
      hits.textContent = 'Type a word or a phrase first.'
      return
    }
    if (found?.query === wanted && found.matches.length)
      return choose((active + 1) % found.matches.length)
    searching.abort()
    searching = new AbortController()
    const { signal } = searching
    clearFound()
    marks()
    hits.textContent = 'Searching…'
    void job(
      async () => {
        const client = await connect()
        const part = ({ page: at }: { page: number }) => {
          hits.textContent = `Searching page ${at} of ${pages.length}…`
        }
        const result = await client.call('searchPaper', { query: wanted }, { signal, part })
        if (signal.aborted) return
        found = { ...result, query: wanted }
        showFound(found)
      },
      signal,
      (error) => {
        hits.textContent = `The search stopped. ${textOf(error)}`
        hits.className = 'problem'
      },
    )
  }
  function showFound({ matches, more, failed, words, query: wanted }: Found) {
    const missed = failed.length
      ? ` ${count(failed.length, 'page')} could not be read: ${failed.slice(0, 8).join(', ')}${failed.length > 8 ? ' and more' : ''}.`
      : ''
    if (!matches.length) {
      hits.className = 'problem'
      hits.textContent =
        (words
          ? `No match for “${wanted}” in ${count(pages.length, 'page')}. Try a shorter part of the word.`
          : 'This PDF has no text layer, so there is nothing to search. Scans need a text recognition (OCR) program first.') +
        missed
      return
    }
    const on = new Set(matches.map((match) => match.page)).size
    hits.textContent = `${more ? 'The first ' : ''}${count(matches.length, 'match', 'matches')} on ${count(on, 'page')}. Press Enter again for the next one.${missed}`
    element('results').hidden = false
    list.replaceChildren(
      ...matches.map((match, i) => {
        const item = button(h('span', {}, `Page ${match.page}`), () => choose(i))
        item.append(h('span', {}, match.before, ' ', h('mark', {}, match.found), ' ', match.after))
        return h('li', {}, item)
      }),
    )
    const here = matches.findIndex((match) => match.page >= page)
    choose(Math.max(0, here))
  }

  async function copy(value: string, done: string) {
    try {
      await navigator.clipboard.writeText(value)
      copied.textContent = done
    } catch {
      copied.textContent = 'Your browser did not allow the copy. Select the text below instead.'
      element('words').focus()
    }
  }

  function save() {
    const size = pages[page - 1]
    if (!size || !file) return
    if (!width.checkValidity()) {
      saved.textContent = `Enter a whole number from ${width.min} to ${width.max}.`
      return width.focus()
    }
    const at = page
    const name = `${file.name.replace(/\.pdf$/iu, '')}-page-${at}.png`
    const wide = width.valueAsNumber
    exporting = new AbortController()
    const { signal } = exporting
    saving.disabled = true
    saved.textContent = 'Making the PNG…'
    void job(
      async () => {
        const client = await connect()
        const picture = await client.call('savePaper', { page: at, width: wide }, { signal })
        const href = URL.createObjectURL(picture.blob)
        h('a', { href, download: name }).click()
        setTimeout(() => URL.revokeObjectURL(href), 60_000)
        saved.textContent = `Saved ${name}: ${picture.width} × ${picture.height} pixels, ${Math.ceil(picture.blob.size / 1000).toLocaleString('en-US')} kB.`
      },
      signal,
      (error) => {
        saved.textContent = explainPdf(textOf(error), file?.name ?? 'The file', at)
      },
    ).finally(() => {
      saving.disabled = false
      if (signal.aborted) saved.textContent = ''
    })
  }

  element('choose').onclick = () => files.click()
  files.onchange = () => {
    const [first] = files.files ?? []
    files.value = ''
    if (first) open(first)
  }
  element('sample').onclick = async () => {
    sample.abort()
    sample = new AbortController()
    const { signal } = sample
    say('Loading the sample…')
    try {
      const response = await fetch('/demo-data/app/pdf/sample.pdf', { credentials: 'omit', signal })
      if (!response.ok) throw new Error()
      const blob = await response.blob()
      if (!signal.aborted) open(new File([blob], 'sample.pdf', { type: 'application/pdf' }))
    } catch {
      if (signal.aborted) return
      say('The sample could not be loaded. Check your connection and try again.', true)
    }
  }
  const main = element('main')
  main.ondragover = (event) => {
    event.preventDefault()
    drop.classList.add('active')
  }
  main.ondragleave = () => drop.classList.remove('active')
  main.ondrop = (event) => {
    event.preventDefault()
    drop.classList.remove('active')
    const dropped = [...(event.dataTransfer?.files ?? [])]
    const [first] = dropped
    if (!first) return
    if (dropped.length > 1) return say('Drop one PDF at a time.', true)
    open(first)
  }
  element('stop').onclick = () => {
    disconnect()
    sheet.classList.remove('stale')
    if (!found) hits.textContent = ''
    say(
      pages.length ? 'Stopped. Choose a page to go on.' : 'Stopped. Choose a file to start again.',
    )
  }
  previous.onclick = () => show(page - 1)
  next.onclick = () => show(page + 1)
  number.onchange = () => {
    if (Number.isInteger(number.valueAsNumber)) show(number.valueAsNumber)
    else number.value = String(page)
  }
  smaller.onclick = () => {
    zoom--
    show(page)
  }
  larger.onclick = () => {
    zoom++
    show(page)
  }
  byId('search', HTMLFormElement).onsubmit = (event) => {
    event.preventDefault()
    search()
  }
  // The clear button of a search field empties it without a submit.
  query.addEventListener('search', () => {
    if (query.value) return
    searching.abort()
    clearFound()
    marks()
  })
  copyText.onclick = () => {
    if (text)
      void copy(
        text.lines.map((line) => line.map(([word]) => word).join(' ')).join('\n'),
        `Copied the text of page ${page}.`,
      )
  }
  copyBoxes.onclick = () => {
    if (text)
      void copy(
        JSON.stringify({ page, ...text }),
        `Copied the words with their boxes, in pixels of a page drawn ${text.width} pixels wide.`,
      )
  }
  byId('save', HTMLFormElement).onsubmit = (event) => {
    event.preventDefault()
    save()
  }
}

/** A box in parts of the picture it was measured on. */
function inside(box: Box, size: { readonly width: number; readonly height: number }): Box {
  return {
    x: box.x / size.width,
    y: box.y / size.height,
    width: box.width / size.width,
    height: box.height / size.height,
  }
}
