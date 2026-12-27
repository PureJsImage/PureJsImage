// The page side of the citation tool. A worker reads the files, so the page stays quick.
import type { Citation, CitedRegion, PictureChoice } from '../../../../src/cite/types.ts'
import { Client, Newest } from '../app/client.ts'
import { button, byId, h } from '../app/dom.ts'
import type { Area } from '../app/protocol.ts'
import { explainPdf, plainNote } from '../pdf/notes.ts'
import type { DrawnNote } from '../pdf/paper.ts'
import { quote } from '../pictures/controls.ts'
import { explainError } from '../pictures/errors.ts'
import { holdsCitation, mostJson, readLink, readText, type Shared, writeLink } from './link.ts'
import { createSheet, type Drawn } from './sheet.ts'
import {
  bytesOf,
  checkTitles,
  factsOf,
  findTitles,
  namedTitle,
  pictureName,
  roleName,
  savingOf,
  short,
  shownValue,
  type Tone,
  whereOf,
} from './words.ts'
import type { CiteCalls, Question, Search, ShownPicture } from './work.ts'

type Made = CiteCalls['citeMake']['give']
type Checked = CiteCalls['citeCheck']['give']
type Whole = CiteCalls['citeSheet']['give']
interface Doc {
  readonly file: File
  readonly pdf: boolean
  pages: readonly { readonly width: number; readonly height: number }[]
}

const budgets = [16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 1568] as const
const usualBudget = 512
/** The largest PDF that the library opens. */
const mostFile = 256 * 2 ** 20
const mostBlankPages = 6
/** `cite` gives no more places than this. */
const mostPlaces = 8
/** The picture for the model shrinks to this share of its size. A narrower screen scrolls it. */
const leastShare = 0.6

const signs: Record<Tone, string> = {
  yes: 'M5 12.5l4.5 4.5L19 7.5',
  unclear: 'M9 9.2a3 3 0 1 1 4.6 2.5c-1 .7-1.6 1.2-1.6 2.6M12 18v.1',
  no: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
}
const element = (id: string) => byId(id, HTMLElement)
const input = (id: string) => byId(id, HTMLInputElement)
const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
/** A value such as -5 needs the equals sign, because it looks like another option. */
const flag = (name: string, value: string) =>
  ` --${name}${value.startsWith('-') ? '=' : ' '}${quote(value)}`

export function start() {
  const files = input('files')
  const message = element('message')
  const technical = byId('technical', HTMLDetailsElement)
  const json = byId('json', HTMLTextAreaElement)
  const slider = input('budget')
  const model = byId('model', HTMLSelectElement)
  const image = byId('picture', HTMLImageElement)
  const number = input('number')
  const address = input('address')

  const invitation = element('opened').textContent ?? ''
  let doc: Doc | undefined
  let worker: Client | undefined
  let ready: Promise<Client> | undefined
  /** A citation that someone gave stays when another document comes. */
  let mode: 'check' | 'make' = 'make'
  let places: readonly Citation[] = []
  let at = 0
  /** The person asked by the names of a row and a column, so the value is the answer. */
  let named = false
  /** The last search, when the command in a terminal gives its first place too. */
  let searched: Search | undefined
  /** The answer for each place of a list that someone gave. */
  let answers: readonly Tone[] = []
  /** What the sheet shows now. */
  let sheetOf: PictureChoice | undefined
  /** False while it draws, and after a new task or Stop ended the drawing. */
  let sheetDone = false
  let whole: Whole | undefined
  let drawnNotes: readonly DrawnNote[] = []
  let shot: ShownPicture | undefined
  let link = ''
  let main = new AbortController()
  let drawing = new AbortController()
  const redraws = new Newest()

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
  async function job(task: () => Promise<void>, signal: AbortSignal) {
    busy(1)
    try {
      await task()
    } catch (error) {
      if (!signal.aborted) problem(error)
    } finally {
      busy(-1)
    }
  }
  /** Start the next task of the person. It ends the one before. */
  function next() {
    main.abort()
    drawing.abort()
    redraws.stop()
    main = new AbortController()
    technical.hidden = true
    technical.open = false
    return main.signal
  }
  function explain(original: string) {
    const name = doc?.file.name ?? 'The file'
    // A damaged link or citation says nothing about the document.
    if (/^This (?:link|citation) /u.test(original)) return original
    if (!/password|encrypt|damaged|limit|memory|worker stopped|cut off|too large/iu.test(original))
      return original
    return doc?.pdf ? explainPdf(original, name) : explainError(original, name).message
  }
  function problem(error: unknown) {
    const original = textOf(error)
    const words = explain(original)
    say(words, true)
    element('original').textContent = original
    technical.hidden = words === original
  }

  function disconnect() {
    next()
    worker?.close()
    worker = undefined
    ready = undefined
  }
  /** The open file. After Stop the worker starts again and opens the file once more. */
  function connect() {
    ready ??= (async () => {
      if (!doc) throw new Error('Choose a document first.')
      const client = new Client()
      worker = client
      if (doc.pdf) doc.pages = (await client.call('openPaper', doc.file)).pages
      return client
    })()
    return ready
  }

  const budget = () => ({
    for: model.value,
    maxTokens: budgets[slider.valueAsNumber] ?? usualBudget,
  })

  // The whole page

  const sheet = createSheet({
    async draw(width) {
      if (whole) {
        const { bitmap } = whole
        return { bitmap, width: bitmap.width, height: bitmap.height, final: true }
      }
      const page = sheetOf?.page
      if (page === undefined) return
      drawing.abort()
      drawing = new AbortController()
      const { signal } = drawing
      let drawn: Drawn | undefined
      await job(async () => {
        const client = await connect()
        const made = await client.call('drawPaper', { page, width }, { signal })
        if (signal.aborted) return made.bitmap.close()
        drawnNotes = made.notes.map((note) => ({
          ...note,
          box: {
            x: note.box.x / made.width,
            y: note.box.y / made.height,
            width: note.box.width / made.width,
            height: note.box.height / made.height,
          },
        }))
        drawn = made
      }, signal)
      return drawn
    },
    choose: (index) => focusPart(index),
    drag(part) {
      // Dragging stops a finger from scrolling, so it goes off again after each part.
      if (!matchMedia('(pointer: fine)').matches) sheet.pick(false)
      citePart(mirrored(part))
    },
  })

  /** Between the picture on the page and the pixels of the file. It is its own opposite. */
  const mirrored = <T extends Area>(part: T): T => ({
    ...part,
    ...(whole?.flipX ? { x: 1 - part.x - part.width } : {}),
    ...(whole?.flipY ? { y: 1 - part.y - part.height } : {}),
  })

  const sameChoice = (a: PictureChoice | undefined, b: PictureChoice) =>
    JSON.stringify(a) === JSON.stringify(b)

  /** Show a page or a picture, with the parts of the citation when it is about this one. */
  async function showWhole(choice: PictureChoice, signal: AbortSignal, range?: Citation['range']) {
    if (!doc) return
    const desk = element('desk')
    desk.dataset.kind = doc.pdf ? 'paper' : 'picture'
    const label = `${pictureName(choice)} of ${doc.file.name}`
    const pages = doc.pages.length
    element('pager').hidden = !doc.pdf || pages < 2 || choice.page === undefined
    if (choice.page !== undefined) {
      number.value = String(choice.page)
      number.max = String(pages)
      element('count').textContent = `of ${pages.toLocaleString('en-US')}`
      byId('previous', HTMLButtonElement).disabled = choice.page <= 1
      byId('next', HTMLButtonElement).disabled = choice.page >= pages
    }
    if (!sheetDone || !sameChoice(sheetOf, choice) || range) {
      sheetDone = false
      whole = undefined
      drawnNotes = []
      sheetOf = choice
      if (choice.page === undefined) {
        const client = await connect()
        const made = await client.call(
          'citeSheet',
          { file: doc.file, picture: choice, ...(range ? { range } : {}) },
          { signal },
        )
        if (signal.aborted) return made.bitmap.close()
        whole = made
        desk.hidden = false
        sheetDone = await sheet.show(made, label)
      } else {
        const size = doc.pages[choice.page - 1]
        if (!size) return
        desk.hidden = false
        const done = await sheet.show(size, label)
        // Another page can be on its way by now.
        if (sheetOf === choice) sheetDone = done
      }
      if (signal.aborted) return
    }
    showParts()
  }
  function showParts() {
    const citation = places[at]
    const here = citation && sameChoice(sheetOf, citation.picture) && marked.length
    sheet.parts(
      here
        ? marked.map(({ role, x, y, width, height }) =>
            mirrored({
              role,
              x: x / citation.size.width,
              y: y / citation.size.height,
              width: width / citation.size.width,
              height: height / citation.size.height,
            }),
          )
        : [],
    )
  }
  /** The parts that this document has. */
  let marked: readonly Omit<CitedRegion, 'pixels'>[] = []

  async function focusPart(index: number, near = true) {
    const citation = places[at]
    if (!citation) return
    for (const [i, item] of [...element('parts').querySelectorAll('button')].entries())
      item.setAttribute('aria-pressed', String(i === index))
    if (!sameChoice(sheetOf, citation.picture) || (near && !sheetDone))
      await job(() => showWhole(citation.picture, main.signal, citation.range), main.signal)
    sheet.focus(index, near)
  }

  // Answers

  function showVerdict(tone: Tone, title: string, reason: string) {
    const verdict = element('verdict')
    verdict.hidden = false
    verdict.dataset.tone = tone
    verdict.querySelector('path')?.setAttribute('d', signs[tone])
    element('verdict-title').textContent = title
    element('reason').textContent = reason
    element('spoken').textContent = `${title}. ${reason}`
    element('extra').replaceChildren()
    element('facts').replaceChildren()
    element('blank-pages').replaceChildren()
    element('blank-pages').hidden = true
  }
  function showChecked(citation: Citation, checked: Checked) {
    if (!doc) return
    showVerdict(checked.same, checkTitles[checked.same], checked.reason)
    if (!checked.checks.file)
      element('extra').append(
        h(
          'p',
          {},
          `The citation is about ${citation.file.name ?? 'a file'} with ${bytesOf(citation.file.bytes)}. You opened ${doc.file.name} with ${bytesOf(doc.file.size)}.`,
        ),
      )
    element('facts').append(
      ...factsOf(checked).map(({ good, text }) =>
        h('li', { class: good === undefined ? 'none' : good ? 'good' : 'bad' }, text),
      ),
    )
  }
  function showFound(made: Made, part: boolean) {
    const { found, reason, doubts, citations } = made
    const [first] = citations
    if (named) {
      const value = first ? shownValue(first) : ''
      const noted = found === 'yes' && doubts.length > 0
      showVerdict(noted ? 'unclear' : found, namedTitle(found, value, doubts.length), reason)
      if (noted) element('extra').append(...doubts.map((note) => h('p', {}, note)))
    } else showVerdict(found, part ? 'Cited' : findTitles[found], reason)
    // The words of these pages are in their pictures, so a person has to look.
    if (made.found !== 'yes' && made.pagesWithoutWords.length) {
      const line = element('blank-pages')
      line.hidden = false
      line.append(
        'Not searched, because these pages have no stored words:',
        ...made.pagesWithoutWords
          .slice(0, mostBlankPages)
          .map((page) => button(`Page ${page}`, () => browse(page))),
      )
    }
  }

  function showPlaces() {
    const list = element('places-list')
    element('places').hidden = places.length < 2
    element('places-more').hidden = mode === 'check' || places.length < mostPlaces
    list.replaceChildren(
      ...places.map((citation, i) => {
        const answer = mode === 'check' ? answers[i] : undefined
        // A search by names finds other values, and a search for a value the same one.
        const value = named ? shownValue(citation) || 'Empty' : ''
        const where = `${value ? `${value}: ` : ''}${whereOf(citation)}`
        const item = button(answer ? `${checkTitles[answer]}: ${where}` : where, () =>
          choosePlace(i),
        )
        item.setAttribute('aria-pressed', String(i === at))
        return h('li', {}, item)
      }),
    )
  }

  function showShot(picture: ShownPicture | undefined, overview: number) {
    shot = picture
    element('seen').hidden = !picture
    if (!picture) return
    const old = image.src
    image.src = URL.createObjectURL(picture.blob)
    if (old.startsWith('blob:')) URL.revokeObjectURL(old)
    image.width = picture.width
    image.height = picture.height
    image.alt = picture.shows
    // On a small screen the letters keep a readable size, and the value itself is in view.
    const { place } = picture
    const box = element('shot')
    const wide = box.clientWidth < leastShare * picture.width
    box.classList.toggle('wide', wide)
    box.tabIndex = wide ? 0 : -1
    box.scrollLeft = wide ? place.x + place.width + 24 - box.clientWidth : 0
    element('shows').textContent = picture.shows
    const most = Math.max(picture.tokens, overview)
    element('own-bar').style.width = `${(100 * picture.tokens) / most}%`
    element('whole-bar').style.width = `${(100 * overview) / most}%`
    element('own-tokens').textContent =
      `${picture.tokens.toLocaleString('en-US')} tokens, ${savingOf(picture.tokens, overview)}`
    element('whole-tokens').textContent = `${overview.toLocaleString('en-US')} tokens`
  }

  function showWords(citation: Citation, now: Checked['regions'] | undefined) {
    const shown = now ?? citation.regions
    element('parts-title').textContent = shown.length
      ? 'What stands there'
      : 'What the citation says'
    element('parts').replaceChildren(
      ...(shown.length ? shown : citation.regions).map(({ role, text }, i) => {
        const then = citation.regions[i]?.text
        const words = [
          h('i', { class: `swatch ${role}`, 'aria-hidden': 'true' }),
          h('strong', {}, roleName(role, citation)),
          text ? h('bdi', {}, text) : h('span', { class: 'hint' }, 'No stored words'),
          now && then !== undefined && then !== text
            ? h('span', { class: 'changed' }, 'The citation says ', h('bdi', {}, short(then, 200)))
            : undefined,
        ]
        if (!shown.length) return h('li', {}, ...words)
        const item = button('', () => void focusPart(i), { 'aria-pressed': 'false' })
        item.append(...words.filter((word) => word !== undefined))
        return h('li', {}, item)
      }),
    )
  }

  /** Warnings that the drawing of this page gives, for the parts of the citation. */
  function ownNotes(citation: Citation) {
    const { width, height } = citation.size
    const known = (kind: string) => {
      const name = /^Font (.+) replaced$/u.exec(kind)?.[1] ?? kind
      return citation.notes.some((note) => note.includes(name))
    }
    return drawnNotes
      .filter(
        ({ kind, box }) =>
          !known(kind) &&
          marked.some(
            (part) =>
              part.x / width < box.x + box.width &&
              box.x < (part.x + part.width) / width &&
              part.y / height < box.y + box.height &&
              box.y < (part.y + part.height) / height,
          ),
      )
      .map(plainNote)
  }
  function showNotes(citation: Citation, notes: readonly string[], more: readonly string[] = []) {
    const all = [...new Set([...notes, ...(mode === 'check' ? ownNotes(citation) : []), ...more])]
    element('notes').replaceChildren(
      ...(all.length ? all : ['There is no warning about this place.']).map((note) =>
        h('li', {}, note),
      ),
    )
  }

  async function writeOut(citation: Citation) {
    const text = JSON.stringify(citation, null, 2)
    element('shown-json').textContent = text
    element('kept').textContent = ''
    element('kept-text').hidden = true
    const command = 'npx purejsimage cite'
    const name = quote(`./${doc?.file.name ?? 'document'}`)
    const saved = `./${base()}-citation`
    const { maxTokens, for: model } = budget()
    const search = mode === 'make' && at === 0 ? searched : undefined
    const make = search
      ? [
          `${command} ${name}`,
          ...('find' in search
            ? [flag('find', search.find)]
            : [
                search.row ? flag('row', search.row) : '',
                search.heading ? flag('heading', search.heading) : '',
              ]),
          search.near ? flag('near', search.near) : '',
          search.page ? ` --page ${search.page}` : '',
          model === 'claude' ? '' : ` --for ${model}`,
          ` --max-tokens ${maxTokens} --output ${quote(`${saved}.png`)}\n`,
        ].join('')
      : ''
    element('command').textContent = `${make}${command} ${quote(`${saved}.json`)} ${name}`
    element('command-json').hidden = search !== undefined
    element('command-names').hidden = !search || 'find' in search
    // The browser lets a page copy only at once after a click, so the link is ready before.
    link = ''
    address.setCustomValidity('')
    try {
      link = `${location.origin}${location.pathname}${await writeLink(citation, address.value.trim())}`
    } catch (error) {
      address.setCustomValidity(textOf(error))
    }
  }

  function showEvidence(
    citation: Citation,
    given: Pick<Checked, 'overviewTokens'> &
      Partial<Pick<Checked, 'regions' | 'picture' | 'notes'>>,
  ) {
    marked = given.regions ?? citation.regions
    element('desk').hidden = false
    element('evidence').hidden = false
    showShot(given.picture, given.overviewTokens)
    showWords(citation, given.regions)
    showNotes(citation, given.notes ?? citation.notes)
    void writeOut(citation)
  }

  function clearResult() {
    marked = []
    for (const id of ['verdict', 'places', 'seen', 'evidence', 'desk', 'needs'])
      element(id).hidden = true
    element('spoken').textContent = ''
    sheetOf = undefined
  }

  /** Check each citation that someone gave, and show the worst answer. */
  async function checkAll(signal: AbortSignal) {
    const all: Tone[] = []
    answers = all
    // One citation needs only the check that shows it.
    for (const [i, citation] of (places.length > 1 ? places : []).entries()) {
      if (!doc) return
      say(`Checking place ${i + 1} of ${places.length}…`)
      const client = await connect()
      const ask = { file: doc.file, citation, budget: budget() }
      const { same } = await client.call('citeCheck', ask, { signal })
      if (signal.aborted) return
      all.push(same)
    }
    const worst = (['no', 'unclear', 'yes'] as const).find((answer) => all.includes(answer))
    await check(worst ? all.indexOf(worst) : 0, signal)
  }
  /** Compare the place with the citation, and show it. */
  async function check(index: number, signal: AbortSignal) {
    const citation = places[index]
    if (!citation || !doc) return
    at = index
    say(mode === 'check' ? 'Checking the place…' : 'Reading the place…')
    const client = await connect()
    const checked = await client.call(
      'citeCheck',
      { file: doc.file, citation, budget: budget() },
      { signal },
    )
    if (signal.aborted) return
    if (mode === 'check') showChecked(citation, checked)
    showPlaces()
    showEvidence(citation, checked)
    say('')
    if (mode === 'check') element('verdict').scrollIntoView({ block: 'nearest' })
    // The place can be on a page that this file does not have. Its first page still helps.
    const { page } = citation.picture
    if (page !== undefined && !doc.pdf) return showWhole({}, signal)
    const there = page === undefined || page <= doc.pages.length
    await showWhole(there ? citation.picture : { page: 1 }, signal, citation.range)
    if (signal.aborted) return
    if (marked.length) await focusPart(0, false)
    if (mode === 'check') await moreNotes(citation, checked, signal)
  }
  /** An edited citation can leave out its warnings, so ask the file again. */
  async function moreNotes(citation: Citation, { notes }: Checked, signal: AbortSignal) {
    const { page } = citation.picture
    showNotes(citation, notes)
    if (page === undefined || !marked.length || !doc?.pdf || page > doc.pages.length) return
    if (notes.some((note) => note.includes('text recognition'))) return
    const client = await connect()
    const text = await client.call('readPaper', { page }, { signal })
    if (signal.aborted || !text.notes.some((note) => note.includes('Invisible text'))) return
    showNotes(citation, notes, [
      'This page has words from text recognition of a scan. They can be wrong. Compare them with the picture.',
    ])
  }

  function choosePlace(index: number) {
    const signal = next()
    const citation = places[index]
    // The person decides now, so the answer of the search is no longer the last word.
    if (mode === 'make' && citation) {
      const value = named ? shownValue(citation) || 'an empty cell' : ''
      const title = value ? `Chosen: ${value}` : 'Chosen'
      showVerdict('yes', title, `You chose this place: ${whereOf(citation)}.`)
    }
    void job(() => check(index, signal), signal)
  }

  function make(question: Question) {
    if (!doc) return say('Choose a document first.', true)
    const signal = next()
    const { file } = doc
    const part = 'part' in question
    say(part ? 'Citing this part…' : 'Searching…')
    void job(async () => {
      const client = await connect()
      const made = await client.call('citeMake', { file, question, budget: budget() }, { signal })
      if (signal.aborted) return
      mode = 'make'
      places = made.citations
      at = 0
      // The command keeps the best place of a clear answer, and every place of an unclear one.
      searched = !part && (made.found === 'yes' || places.length === 1) ? question : undefined
      named = !part && !('find' in question)
      say('')
      showFound(made, part)
      showPlaces()
      const [first] = places
      if (!first) {
        marked = []
        element('seen').hidden = true
        element('evidence').hidden = true
        const [blank] = made.pagesWithoutWords
        return showWhole(sheetOf ?? { page: blank ?? 1 }, signal)
      }
      showEvidence(first, made)
      element('verdict').scrollIntoView({ block: 'nearest' })
      await showWhole(first.picture, signal, first.range)
      if (!signal.aborted) await focusPart(0, false)
    }, signal)
  }
  function citePart(part: Area) {
    const picture = sheetOf ?? {}
    const known = places.find((citation) => sameChoice(citation.picture, picture))
    make({ part, picture, ...(known ? { size: known.size } : {}) })
  }

  /** Look at a page without a new citation. */
  function browse(page: number) {
    if (!doc) return
    const wanted = Math.max(1, Math.min(doc.pages.length, page))
    drawing.abort()
    const { signal } = main
    void job(() => showWhole(doc?.pdf ? { page: wanted } : {}, signal), signal)
  }

  // Files, citations and links

  /** Open a document. A question can follow at once. */
  function open(file: File, question?: Question) {
    disconnect()
    clearResult()
    element('opened').textContent = invitation
    doc = undefined
    if (mode === 'make') places = []
    const { signal } = main
    say(`Opening ${file.name}…`)
    void job(async () => {
      // PDF programs allow a few bytes before the header.
      const head = await file.slice(0, 1032).text()
      if (signal.aborted) return
      if (!file.size) throw new Error(`Choose another file. ${file.name} is empty.`)
      doc = { file, pdf: head.includes('%PDF-'), pages: [] }
      try {
        await connect()
        if (signal.aborted) return
        const pages = doc.pages.length
        element('opened').textContent =
          `${file.name}, ${bytesOf(file.size)}${doc.pdf ? `, ${pages.toLocaleString('en-US')} page${pages === 1 ? '' : 's'}` : ''}`
        element('choose').textContent = 'Choose another'
        if (mode === 'check' && places.length) {
          sheet.pick(false)
          return await checkAll(signal)
        }
        sheet.pick(matchMedia('(pointer: fine)').matches)
        if (question) return make(question)
        await showWhole(doc.pdf ? { page: 1 } : {}, signal)
        if (signal.aborted) return
        say('')
      } catch (error) {
        if (signal.aborted) return
        // A file that shows nothing is as good as none. A checked citation stays.
        if (element('evidence').hidden && (!sheetOf || (!doc.pdf && !whole))) {
          problem(error)
          doc = undefined
          clearResult()
          if (mode === 'check') showNeeds()
          return
        }
        throw error
      }
    }, signal)
  }

  let remote: string | undefined
  function showNeeds() {
    const [citation] = places
    if (!citation) return
    const { name, bytes, sha256 } = citation.file
    element('needs').hidden = false
    element('needs-name').textContent = name ?? 'not given'
    element('needs-size').textContent = bytesOf(bytes)
    element('needs-hash').textContent = sha256
    const words = citation.regions[0]?.text
    element('needs-place').textContent =
      `${whereOf(citation)}${words ? `. It says “${short(words)}”.` : ''}`
    element('remote').hidden = !remote
    if (remote) {
      element('remote-address').textContent = remote
      element('remote-host').textContent = new URL(remote).host
    }
  }
  /** Take a citation that someone gave. */
  function take(shared: Shared) {
    const signal = next()
    clearResult()
    mode = 'check'
    named = false
    places = shared.citations
    at = 0
    remote = shared.address
    address.value = remote ?? ''
    say('')
    sheet.pick(false)
    if (doc) void job(() => checkAll(signal), signal)
    else showNeeds()
  }
  function read(shared: Promise<Shared>) {
    const signal = next()
    return shared.then(
      (given) => {
        if (signal.aborted) return false
        take(given)
        return true
      },
      (error) => {
        if (!signal.aborted) problem(error)
        return false
      },
    )
  }
  const readHash = () => {
    if (holdsCitation(location.hash)) void read(readLink(location.hash))
  }

  /** A document, a citation, or both. */
  async function receive(list: readonly File[]) {
    const isJson = ({ name, type }: File) => /\.json$/iu.test(name) || type === 'application/json'
    const [document, ...others] = list.filter((file) => !isJson(file))
    const [citation, ...more] = list.filter(isJson)
    if (others.length || more.length)
      return say('Choose one document and one citation at a time.', true)
    if (citation) {
      if (citation.size > 4 * mostJson)
        return say(`${citation.name} is too large for a citation.`, true)
      // The document comes after its citation, so that the check runs once.
      if (document) doc = undefined
      if (!(await read(citation.text().then(readText)))) return
    }
    if (document) open(document)
  }

  /** Read a file from the web, but stop when it gets too large. */
  async function fetched(from: string, name: string, signal: AbortSignal) {
    const response = await fetch(from, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    })
    if (!response.ok) throw new Error(`The site answered with status ${response.status}.`)
    const reader = response.body?.getReader()
    if (!reader) throw new Error('The site sent no file.')
    const parts: Uint8Array<ArrayBuffer>[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return new File(parts, name)
      size += value.length
      if (size > mostFile) {
        await reader.cancel()
        throw new Error('This file is larger than 256 MiB. Download it yourself and split it.')
      }
      parts.push(value)
    }
  }
  function load(from: string) {
    const { host, pathname } = new URL(from)
    const last = pathname.split('/').at(-1) || 'document'
    let name = last
    try {
      name = decodeURIComponent(last)
    } catch {
      // Keep the letters of the address.
    }
    const signal = next()
    say(`Loading ${name} from ${host}…`)
    void job(async () => {
      let file: File
      try {
        file = await fetched(from, name, signal)
      } catch (error) {
        if (signal.aborted) return
        // The browser does not say why. Most sites do not let other sites read their files.
        throw error instanceof TypeError
          ? new Error(
              `${host} does not let this page read the file. Open the address yourself, save the file and choose it here.`,
            )
          : error
      }
      if (!signal.aborted) open(file)
    }, signal)
  }

  /** Show the fields for a value or for names, as chosen. */
  function showWay() {
    const names = input('by-names').checked
    element('way-value').hidden = names
    element('way-names').hidden = !names
  }
  /** Put a question into the form. */
  function write(question: Search) {
    const { find, row, heading, near } = { find: '', row: '', heading: '', near: '', ...question }
    input('find' in question ? 'by-value' : 'by-names').checked = true
    for (const [id, text] of Object.entries({ find, row, heading, near })) input(id).value = text
    input('only').value = String(question.page ?? '')
    showWay()
  }

  /** Open a sample with its citation, or ask it a question. */
  function sample(name: string, next: string | Search) {
    const citation = typeof next === 'string' ? next : undefined
    disconnect()
    const { signal } = main
    doc = undefined
    clearResult()
    say('Loading the sample…')
    const folder = new URL('/demo-data/app/cite/', location.href)
    void job(async () => {
      let file: File
      let text: string | undefined
      try {
        ;[file, text] = await Promise.all([
          fetched(new URL(name, folder).href, name, signal),
          citation
            ? fetched(new URL(citation, folder).href, citation, signal).then((f) => f.text())
            : undefined,
        ])
      } catch {
        if (signal.aborted) return
        throw new Error('The sample could not be loaded. Check your connection and try again.')
      }
      if (signal.aborted) return
      mode = text ? 'check' : 'make'
      named = false
      places = text ? (await readText(text)).citations : []
      at = 0
      remote = undefined
      address.value = folder.protocol === 'https:' ? new URL(name, folder).href : ''
      if (signal.aborted) return
      if (typeof next === 'string') return open(file)
      write(next)
      open(file, next)
    }, signal)
  }

  // Controls

  const pickFiles = () => files.click()
  for (const id of ['choose', 'needs-choose', 'choose-json']) element(id).onclick = pickFiles
  files.onchange = () => {
    const list = [...(files.files ?? [])]
    files.value = ''
    if (list.length) void receive(list)
  }
  const page = element('main')
  const drop = element('drop')
  page.ondragover = (event) => {
    event.preventDefault()
    drop.classList.add('active')
  }
  page.ondragleave = () => drop.classList.remove('active')
  page.ondrop = (event) => {
    event.preventDefault()
    drop.classList.remove('active')
    const list = [...(event.dataTransfer?.files ?? [])]
    if (list.length) void receive(list)
  }
  element('sample-same').onclick = () => sample('fans-1.pdf', 'fans-citation.json')
  element('sample-changed').onclick = () => sample('fans-2.pdf', 'fans-citation.json')
  element('sample-find').onclick = () => sample('fans-1.pdf', { find: '23.4' })
  element('sample-names').onclick = () =>
    sample('fans-1.pdf', { row: 'High', heading: 'Power (W)', near: 'Fan A' })
  element('load').onclick = () => {
    if (remote) load(remote)
  }
  element('stop').onclick = () => {
    disconnect()
    say(doc ? 'Stopped. Choose what to do next.' : 'Stopped. Choose a document to start again.')
  }
  byId('paste', HTMLFormElement).onsubmit = (event) => {
    event.preventDefault()
    if (json.value.trim()) void read(readText(json.value))
    else {
      say('Paste a citation first.', true)
      json.focus()
    }
  }
  for (const id of ['by-value', 'by-names']) input(id).onchange = showWay
  // A browser can bring back the choice when the page loads again.
  showWay()
  byId('make', HTMLFormElement).onsubmit = (event) => {
    event.preventDefault()
    const names = input('by-names').checked
    const [find = '', row = '', heading = '', near = ''] = ['find', 'row', 'heading', 'near'].map(
      (id) => input(id).value.trim(),
    )
    const only = input('only')
    if (!doc) return say('Choose a document first.', true)
    if (!doc.pdf)
      return say('A search needs the stored words of a PDF. Drag over a part of the picture.', true)
    if (names ? !row && !heading : !find) {
      say(
        names
          ? 'Type the name of a row, of a heading, or of both.'
          : 'Type a value or a few words to find.',
        true,
      )
      return input(names ? 'row' : 'find').focus()
    }
    if (only.value && !(only.valueAsNumber >= 1 && only.valueAsNumber <= doc.pages.length)) {
      say(`Choose a page from 1 to ${doc.pages.length}, or leave it empty.`, true)
      return only.focus()
    }
    make({
      ...(names ? { ...(row ? { row } : {}), ...(heading ? { heading } : {}) } : { find }),
      ...(near ? { near } : {}),
      ...(only.value ? { page: Math.floor(only.valueAsNumber) } : {}),
    })
  }
  byId('box', HTMLFormElement).onsubmit = (event) => {
    event.preventDefault()
    const [x = 0, y = 0, width = 0, height = 0] = ['x', 'y', 'width', 'height'].map(
      (side) => input(`box-${side}`).valueAsNumber / 100,
    )
    if (!(x >= 0 && y >= 0 && x < 1 && y < 1 && width > 0 && height > 0))
      return say('Enter numbers from 0 to 100. Width and height must be above 0.', true)
    citePart(mirrored({ x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) }))
  }

  slider.max = String(budgets.length - 1)
  slider.valueAsNumber = budgets.indexOf(usualBudget)
  function showBudget() {
    const { maxTokens } = budget()
    element('budget-value').textContent = maxTokens.toLocaleString('en-US')
    slider.setAttribute('aria-valuetext', `At most ${maxTokens} tokens`)
  }
  showBudget()
  const redraw = () => {
    showBudget()
    const citation = places[at]
    if (!citation || !doc || !shot) return
    const { file } = doc
    redraws.run(async (signal) => {
      await job(async () => {
        const client = await connect()
        const { picture, overviewTokens } = await client.call(
          'citeCheck',
          { file, citation, budget: budget() },
          { signal },
        )
        if (signal.aborted || places[at] !== citation) return
        showShot(picture, overviewTokens)
        void writeOut(citation)
      }, signal)
    })
  }
  slider.oninput = redraw
  model.onchange = redraw

  byId('previous', HTMLButtonElement).onclick = () => browse(number.valueAsNumber - 1)
  byId('next', HTMLButtonElement).onclick = () => browse(number.valueAsNumber + 1)
  number.onchange = () => {
    if (Number.isInteger(number.valueAsNumber)) browse(number.valueAsNumber)
    else number.value = String(sheetOf?.page ?? 1)
  }

  const base = () => (doc?.file.name ?? 'document').replace(/\.[^.]*$/u, '')
  function save(blob: Blob, name: string) {
    const href = URL.createObjectURL(blob)
    h('a', { href, download: name }).click()
    setTimeout(() => URL.revokeObjectURL(href), 60_000)
    element('kept').textContent = `Saved ${name}.`
  }
  async function copy(text: string, done: string) {
    const area = byId('kept-text', HTMLTextAreaElement)
    area.hidden = true
    try {
      await navigator.clipboard.writeText(text)
      element('kept').textContent = done
    } catch {
      element('kept').textContent = 'Your browser did not allow the copy. Copy the text below.'
      area.hidden = false
      area.value = text
      area.focus()
      area.select()
    }
  }
  element('copy-link').onclick = () => {
    if (link) return void copy(link, 'Copied the link. The reader needs the document too.')
    element('kept').textContent = address.validationMessage
  }
  element('copy-json').onclick = () =>
    void copy(element('shown-json').textContent ?? '', 'Copied the JSON.')
  element('save-json').onclick = () =>
    save(
      new Blob([`${element('shown-json').textContent}\n`], { type: 'application/json' }),
      `${base()}-citation.json`,
    )
  element('save-picture').onclick = () => {
    if (shot) save(shot.blob, `${base()}-cited.${shot.mimeType === 'image/png' ? 'png' : 'jpg'}`)
  }
  address.oninput = () => {
    const citation = places[at]
    if (citation) void writeOut(citation)
  }

  window.addEventListener('hashchange', readHash)
  readHash()
}
