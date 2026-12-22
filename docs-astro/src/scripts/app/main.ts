// The page: what the person has chosen, and what runs because of it.
import type { BlockDescription } from 'purejsimage/blocks'
import type { InspectedDataset, PointResult } from 'purejsimage/inspect'
import { type Agent, offerAgent } from './agent.ts'
import { Client, Newest, wasStopped } from './client.ts'
import { holdsRectangle } from './controls.ts'
import { button, byId, h } from './dom.ts'
import { lineOf, renderFacts, updatePoints } from './facts.ts'
import { chosen, dropped, lacksZarrFiles } from './files.ts'
import { type GalleryState, renderGallery } from './gallery.ts'
import { renderLegend } from './legend.ts'
import {
  holdsProgram,
  parseShared,
  readLink,
  type Shared,
  sharedOfRecipe,
  writeLink,
} from './link.ts'
import { plural, short, unitFor, words } from './numbers.ts'
import { recipeOfHash } from './old-settings.ts'
import { createOutput, firstRecipe, keepsValues, showIn } from './output.ts'
import { createViewer, type Viewer } from './picture.ts'
import { programIn } from './png-program.ts'
import {
  emptyProgram,
  factsText,
  type Language,
  languages,
  type Pixel,
  type Program,
  same,
  textOf,
  toJson,
  type Values,
} from './program.ts'
import type {
  Area,
  Converted,
  Exact,
  LocalFile,
  Opened,
  Picture,
  Place,
  Saved,
  Show,
  StepResult,
} from './protocol.ts'
import { programOfSample, type Sample, samples } from './samples.ts'
import { selectionOf } from './selection.ts'
import { createPicker, createSteps } from './steps.ts'
import { createTable } from './table.ts'

/** Longest side of the pictures while a hand moves, and when it rests. */
const moving = 480
const resting = 1024
/** How long the page waits for the next change before the full computation starts. */
const rest = 250
/** Above this, the page shows tiles, and the full computation needs a click. */
const mostPixels = 100_000_000
/** The same for a file on a server, because all of it would be loaded. */
const mostRemotePixels = 16_000_000

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const placeOf = ({ area, kind, flipX, flipY, swapped }: Picture) => ({
  area,
  kind,
  ...(flipX ? { flipX } : {}),
  ...(flipY ? { flipY } : {}),
  ...(swapped ? { swapped } : {}),
})
const isLanguage = (value: string): value is Language => Object.hasOwn(languages, value)

export function startApp() {
  const app = byId('app', HTMLElement)
  const page = app.dataset.state
  const el = (id: string) => byId(id, HTMLElement)
  const press = (id: string, action: () => void) => {
    const element = byId(id, HTMLButtonElement)
    element.addEventListener('click', action)
    return element
  }

  let blocks: readonly BlockDescription[] = []
  let program: Program = emptyProgram
  let recipe: Values = firstRecipe
  let show: Show = {}
  let place: Place | undefined
  let opened: Opened | undefined
  let sample: { readonly id: string; readonly from: Sample } | undefined
  let gallery: GalleryState | undefined
  let linked: Shared | undefined
  /** The step with open controls. 0 is the opened image. */
  let step = 0
  let final = true
  let results = new Map<number, StepResult>()
  let exact: Exact | undefined
  let shown: Picture | undefined
  let converted: Converted | undefined
  let convertProblem: { readonly message: string; readonly suggested?: Values } | undefined
  let showConverted = page === 'convert'
  let points: readonly Pixel[] = []
  let readings: readonly PointResult[] = []
  let hasTiles = false
  let busy = false
  let columns: readonly string[] = []

  const live = new Client()
  /** The full computation has its own worker, so that it never delays a preview. */
  let full: Client | undefined
  const fullSide = () => {
    if (!full) {
      full = new Client()
      if (place) void full.call('open', askOf(place)).catch(() => {})
    }
    return full
  }
  const pace = new Newest()
  let exactRun = new AbortController()
  let openRun = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let settled: (() => void)[] = []

  const dataset = (): InspectedDataset | undefined => {
    const item = opened?.inspection.datasets.find(({ index }) => index === opened?.dataset)
    const size = opened?.choices?.find((choice) => choice.dataset === opened?.dataset)?.size
    return item && size ? { ...item, width: size[0], height: size[1] } : item
  }
  const askOf = (from: Place) => ({
    ...from,
    ...(opened?.dataset === undefined ? {} : { dataset: opened.dataset }),
  })
  /** A fixed range belongs to the final result. Earlier steps have other values. */
  const colors = (): Show => {
    const { range: _range, ...others } = show
    return shownStep() === program.steps.length ? show : others
  }
  const shownStep = () => (final ? program.steps.length : Math.min(step, program.steps.length))
  const saved = (): Saved => toJson(program)
  const runnable = () => opened?.inspection.status === 'open' && dataset()?.width !== undefined
  const describe = (name: string) => blocks.find((block) => block.name === name)
  const measures = () => program.steps.some(({ block }) => describe(block)?.table)
  const pixels = () => (dataset()?.width ?? 0) * (dataset()?.height ?? 0)
  const large = () => pixels() > (place?.address ? mostRemotePixels : mostPixels)
  const lastKind = () => results.get(program.steps.length)?.kind

  function say(text: string) {
    el('status').textContent = text
  }
  function problem(text: string | undefined) {
    const bar = el('problem')
    bar.hidden = !text
    bar.textContent = text ?? ''
  }

  // The picture.
  const viewer: Viewer = createViewer(byId('canvas', HTMLCanvasElement), {
    async tile(level, x, y, signal) {
      const { bitmap } = await fullSide().call('tile', { level, x, y }, { signal })
      return bitmap
    },
    hover(at, share) {
      hovered = at && share ? { at, share } : undefined
      readOut()
    },
    click(at) {
      if (points.length) return movePoint(at)
      if (exact?.table) table.chooseAt(at)
    },
    changed() {
      quality()
      if (viewer.coarse() && !hasTiles && (exact || large())) void askTiles()
    },
  })
  let hovered: { readonly at: Pixel; readonly share: Pixel } | undefined
  let read: { readonly at: Pixel; readonly text: string } | undefined
  const hoverPace = new Newest()
  function readOut() {
    const box = el('readout')
    if (!hovered || (showConverted && converted)) {
      box.textContent = ''
      return
    }
    const { at, share } = hovered
    const where = `x ${at.x}, y ${at.y}`
    box.textContent = read && same(read.at, at) ? `${where}   ${read.text}` : where
    if (!hasTiles || (read && same(read.at, at))) return
    hoverPace.run(async (signal) => {
      try {
        const { values, unit: name } = await fullSide().call('value', share, { signal })
        const unit = unitFor(name, Math.max(...values.map(Math.abs)))
        const text = values.map((value) => short(value * unit.factor, 5)).join(', ')
        read = { at, text: `${text}${unit.name ? ` ${unit.name}` : ''}` }
        if (same(hovered?.at, at)) box.textContent = `${where}   ${read.text}`
      } catch (error) {
        if (!wasStopped(error)) read = { at, text: '' }
      }
    })
  }

  function quality(note?: string) {
    const text = el('quality')
    const zoom = viewer.scale() * 100
    el('zoom-text').textContent = shown ? `${short(zoom, zoom < 10 ? 2 : 3)}%` : ''
    if (note) {
      text.dataset.kind = 'work'
      text.textContent = note
    } else if (showConverted && converted) {
      text.dataset.kind = 'exact'
      text.textContent = 'New file'
    } else if (!shown) text.textContent = ''
    else if (viewer.exact()) {
      text.dataset.kind = 'exact'
      text.textContent = 'Exact'
    } else {
      text.dataset.kind = 'preview'
      const side = Math.max(shown.bitmap.width, shown.bitmap.height)
      text.textContent = hasTiles && viewer.coarse() ? 'Preview' : `Preview at ${side} px`
    }
  }

  function display(picture: Picture | undefined) {
    shown = picture
    viewer.show(picture)
    renderLegend(el('legend'), picture, colors(), unitOf(), (next) => {
      const { range: _old, ...rest } = next
      const { range } = shownStep() === program.steps.length ? next : show
      show = { ...rest, ...(range ? { range } : {}) }
      changed({ structure: true })
    })
    quality()
  }
  /** The unit of the opened image. A step can change it, and then the page does not claim one. */
  const unitOf = () => {
    if (
      !program.steps.slice(0, shownStep()).every(({ block }) => describe(block)?.gives === 'same')
    )
      return
    const component = dataset()?.components?.[0]
    return program.open.stored ? component?.unit : (component?.conversion?.unit ?? component?.unit)
  }

  async function askTiles() {
    hasTiles = true
    const { signal } = exactRun
    try {
      const steps = program.steps.slice(0, shownStep())
      const asked = { program: toJson({ open: program.open, steps }), show: colors() }
      viewer.tiles(await fullSide().call('tiles', asked, { signal }))
      quality()
    } catch (error) {
      if (!wasStopped(error)) problem(messageOf(error))
    }
  }

  // Runs.
  function stopFull() {
    clearTimeout(timer)
    exactRun.abort(new DOMException('A newer change came', 'AbortError'))
    exactRun = new AbortController()
    hasTiles = false
    read = undefined
    viewer.tiles(undefined)
  }

  /** The opened plane that the live worker holds at the size of a moving picture. */
  let warm: { readonly key: string; readonly done: Promise<unknown> } | undefined
  /**
   * Decode the picture for that size once, and never stop it. Every run of a slider needs it, and
   * for a large photo it takes longer than a run may take.
   */
  function warmUp() {
    const opening = toJson({ open: program.open, steps: [] })
    const key = JSON.stringify(opening)
    if (warm?.key === key) return warm.done
    const asked = { program: opening, size: moving, shown: 0, small: false, show: {} }
    // A later run reports what is wrong with the file.
    warm = { key, done: live.call('trace', asked).catch(() => {}) }
    return warm.done
  }

  function clearDownload() {
    if (!converted && !convertProblem) return
    converted = undefined
    convertProblem = undefined
    output.clear()
  }

  function refresh(isMoving = false) {
    stopFull()
    clearDownload()
    if (!runnable()) return
    busy = true
    exact = undefined
    el('panel-results').toggleAttribute('data-stale', true)
    const asked = {
      program: saved(),
      size: isMoving ? moving : resting,
      shown: shownStep(),
      small: !isMoving,
      show: colors(),
    }
    pace.run(async (signal) => {
      const reached = new Set<number>()
      try {
        if (isMoving) await warmUp()
        signal.throwIfAborted()
        await live.call('trace', asked, {
          signal,
          part(result) {
            reached.add(result.step)
            const { small = results.get(result.step)?.small, picture, ...facts } = result
            results.set(result.step, { ...facts, ...(small ? { small } : {}) })
            if (picture && !(showConverted && converted)) display(picture)
            if (!isMoving || result.step === step) steps.update(stepsState())
          },
        })
        for (const key of results.keys()) if (!reached.has(key)) results.delete(key)
        steps.update(stepsState())
        const failed = Array.from(results.values()).find(({ error }) => error !== undefined)
        problem(undefined)
        if (failed) {
          const text = `Step ${failed.step}, ${failed.block}: ${failed.error}`
          // The open step shows its own message.
          if (failed.step !== step) problem(text)
          renderResults()
          return finish(text)
        }
        if (isMoving) return
        void warmUp()
        timer = setTimeout(() => void settle(), rest)
      } catch (error) {
        if (signal.aborted) return
        problem(messageOf(error))
        finish(messageOf(error))
      }
    })
  }

  /** The full computation: exact picture, table, report and the new file. */
  async function settle() {
    const { signal } = exactRun
    const at = shownStep()
    const withOutput = app.dataset.side === 'output' || app.dataset.tab === 'output'
    if (large()) {
      renderResults()
      void askTiles()
      return finish('The preview is ready.')
    }
    try {
      quality(results.get(at)?.exact && !measures() ? undefined : 'Computing the exact result…')
      const placed = shown && placeOf(shown)
      const made = await fullSide().call(
        'exact',
        {
          program: saved(),
          shown: at,
          ...(placed ? { placed } : {}),
          table: measures(),
          show: colors(),
        },
        { signal },
      )
      exact = made
      columns = made.table?.columns.map(({ name }) => name) ?? columns
      if (made.picture && !(showConverted && withOutput)) display(made.picture)
      renderResults()
      if (made.picture?.kind === 'values' || viewer.coarse()) void askTiles()
      if (withOutput) await convertNow(signal)
      if (signal.aborted) return
      finish(
        made.table
          ? `The exact result is ready: ${plural(made.table.rowCount, 'row')}.`
          : 'The exact result is ready.',
      )
    } catch (error) {
      if (wasStopped(error)) return
      quality()
      problem(messageOf(error))
      finish(messageOf(error))
    }
  }

  function finish(text: string) {
    busy = false
    say(text)
    quality()
    const waiting = settled
    settled = []
    for (const done of waiting) done()
  }

  /** The recipe with the colors on the screen, when the new file shows values. */
  const fullRecipe = (): Values => ({
    ...recipe,
    ...(lastKind() === 'values' && !keepsValues(recipe.format) ? showIn(show) : {}),
  })

  async function convertNow(signal: AbortSignal) {
    const requested = recipe
    renderOutput(true)
    try {
      const made = await fullSide().call(
        'convert',
        { program: saved(), recipe: fullRecipe() },
        { signal },
      )
      if (signal.aborted || recipe !== requested) return
      convertProblem = undefined
      converted = undefined
      if ('choice' in made)
        convertProblem = {
          message: made.choice,
          ...(made.suggested ? { suggested: made.suggested } : {}),
        }
      else converted = made
      await showNew()
    } catch (error) {
      if (wasStopped(error) || signal.aborted || recipe !== requested) return
      converted = undefined
      convertProblem = { message: messageOf(error) }
    }
    renderOutput(false)
  }

  /** Show the new file itself, so that its quality can be judged. */
  async function showNew() {
    if (!showConverted || !converted?.blob.type.startsWith('image/')) return
    const { blob, width, height } = converted
    try {
      const bitmap = await createImageBitmap(blob)
      if (!showConverted || converted?.blob !== blob) return bitmap.close()
      const area = { x: 0, y: 0, width, height }
      display({ bitmap, area, scale: 1, exact: true, kind: 'color' })
    } catch {
      // The browser cannot show this format. The picture of the program stays.
    }
  }

  function outputSoon() {
    clearTimeout(timer)
    clearDownload()
    const { signal } = exactRun
    timer = setTimeout(async () => {
      await convertNow(signal)
      if (!signal.aborted) finish('')
    }, rest)
  }

  // Changes, with a way back.
  interface Moment {
    readonly program: Program
    readonly recipe: Values
    readonly show: Show
  }
  const past: Moment[] = []
  const future: Moment[] = []
  let kept: Moment = { program, recipe, show }
  const undo = press('undo', () => travel(past, future))
  const redo = press('redo', () => travel(future, past))
  function keep() {
    const now = { program, recipe, show }
    if (!same(now, kept)) {
      past.push(kept)
      if (past.length > 200) past.shift()
      future.length = 0
      kept = now
    }
    undo.disabled = !past.length
    redo.disabled = !future.length
  }
  function travel(from: Moment[], to: Moment[]) {
    const moment = from.pop()
    if (!moment) return
    to.push(kept)
    kept = moment
    ;({ program, recipe, show } = moment)
    step = Math.min(step, program.steps.length)
    output.reset()
    renderAll()
    refresh()
    keep()
  }

  /** Everything that follows from a new program. */
  function changed({ moving: isMoving = false, structure = false } = {}) {
    if (!isMoving) keep()
    exact = undefined
    if (structure) renderSteps()
    renderCode()
    if (!isMoving) forgetLink()
    refresh(isMoving)
  }

  function choose(next: number) {
    step = Math.max(0, Math.min(next, program.steps.length))
    renderSteps()
    renderWhich()
    if (!final) {
      exact = undefined
      refresh()
    }
  }
  function look(last: boolean) {
    if (final === last) return
    final = last
    showConverted = false
    renderWhich()
    refresh()
  }

  // Steps.
  const steps = createSteps(byId('steps', HTMLOListElement), {
    change(next, options) {
      program = next
      step = Math.min(step, next.steps.length)
      changed(options)
    },
    choose,
    unitFor: (low, high) => unitFor(unitOf(), Math.max(Math.abs(low), Math.abs(high))),
    addFile: () =>
      new Promise((resolve) => {
        const input = byId('pick-input', HTMLInputElement)
        const done = async () => {
          const [file] = input.files ?? []
          input.value = ''
          input.removeEventListener('cancel', done)
          input.removeEventListener('change', done)
          if (!file || !place) return resolve(undefined)
          // "source" is the opened image.
          const name = file.name === 'source' ? 'source-2' : file.name
          const inputs = [
            ...place.inputs.filter((item) => item.name !== name),
            { name, input: file },
          ]
          place = { ...place, inputs }
          await Promise.all([live.call('inputs', { inputs }), full?.call('inputs', { inputs })])
          resolve(name)
        }
        input.addEventListener('change', done)
        input.addEventListener('cancel', done)
        input.click()
      }),
  })
  const stepsState = () => {
    const { width, height, channels } = dataset() ?? {}
    return {
      program,
      blocks,
      open: step,
      results,
      source: {
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        ...(channels ? { channels } : {}),
      },
      files: place?.inputs.map(({ name }) => name) ?? [],
      columns,
    }
  }
  function renderSteps() {
    const first = opened
      ? selectionOf(
          opened,
          dataset(),
          program.open,
          (open, isMoving) => {
            const { axes, level, stored } = program.open
            // The same place has another value on the next plane. Other axes have other places.
            if (!same([axes, level], [open.axes, open.level])) points = []
            if (stored !== open.stored) {
              const { range: _range, ...rest } = show
              show = rest
            }
            readings = []
            program = { ...program, open }
            changed({ moving: isMoving, structure: !isMoving })
            if (!isMoving) {
              setPoints(points)
              if (stored !== open.stored)
                document.getElementById('open-stored')?.focus({ preventScroll: true })
            }
          },
          (index) => void openPlace(place, { dataset: index }),
        )
      : h('div', { class: 'step-body' }, h('p', { class: 'hint' }, 'Open a file to begin.'))
    const item = program.steps[step - 1]
    const description = item && describe(item.block)
    steps.render(stepsState(), first)
    if (item && description && holdsRectangle(description) && opened)
      byId('steps', HTMLOListElement)
        .querySelector('.step.open .controls')
        ?.before(
          button('Draw it on the picture', async () => {
            const area = await draw()
            if (!area) return
            const next = program.steps.map((old, i) =>
              i === step - 1 ? { ...old, values: { ...old.values, ...area } } : old,
            )
            program = { ...program, steps: next }
            changed({ structure: true })
          }),
        )
  }
  /** Draw on the picture before the chosen step, because the step cuts the rest away. */
  async function draw(): Promise<Area | undefined> {
    const before = [final, step] as const
    final = false
    step = Math.max(0, step - 1)
    if (before[0] || before[1] !== step) {
      refresh()
      await whenPictureIs(step)
    }
    say('Draw a rectangle on the picture. Press Escape to stop.')
    quality('Draw a rectangle on the picture')
    app.dataset.drawing = ''
    const area = await viewer.draw()
    delete app.dataset.drawing
    ;[final, step] = before
    if (!area) refresh()
    return area
  }
  const whenPictureIs = (wanted: number) =>
    new Promise<void>((resolve) => {
      const check = () => (results.has(wanted) && shown ? resolve() : void setTimeout(check, 30))
      setTimeout(check, 60)
    })

  // The list of blocks.
  const pickerBox = el('picker')
  const search = byId('picker-search', HTMLInputElement)
  const picker = createPicker(el('picker-list'), search, (description) => {
    const at = step
    const values = steps.startOf(description, at)
    const next = [...program.steps]
    next.splice(at, 0, { block: description.name, values })
    program = { ...program, steps: next }
    step = at + 1
    openPicker(false)
    renderWhich()
    changed({ structure: true })
    steps.focusStep(step)
  })
  const add = press('add-step', () => openPicker(pickerBox.hidden !== false))
  function openPicker(open: boolean) {
    pickerBox.hidden = !open
    add.setAttribute('aria-expanded', String(open))
    if (open) {
      picker.show(blocks, results.get(step)?.kind)
      search.focus()
      pickerBox.scrollIntoView({ block: 'nearest' })
    }
  }
  pickerBox.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    openPicker(false)
    add.focus()
  })

  // The table and the report.
  // A browser leaves a heading half hidden when it gets the focus.
  el('table').addEventListener('focusin', ({ target }) => {
    if (target instanceof HTMLElement)
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  const table = createTable(el('table'), (row, area) => {
    const label = row === undefined ? '' : String(row + 1)
    viewer.mark(area ? [{ ...area, label }] : [])
    if (area) viewer.goTo(area)
    if (row !== undefined) say(`Row ${label}`)
  })
  function renderResults() {
    const { table: rows, report = '', changes = [] } = exact ?? {}
    el('panel-results').toggleAttribute('data-stale', false)
    table.show(rows)
    el('table-actions').hidden = !rows
    el('table-head').hidden = page !== 'playground' && !program.steps.length
    const none = measures()
      ? large()
        ? 'This image is large. The table needs all of it.'
        : ''
      : 'Add a step that measures, such as counting objects, to get a table.'
    el('table-note').textContent = rows
      ? `${plural(rows.rowCount, 'row')}${exact?.exact ? '' : ', estimates'}`
      : opened
        ? none
        : ''
    if (measures() && large() && !exact)
      el('table').replaceChildren(
        button('Measure the whole image', async () => {
          quality('Computing the exact result…')
          try {
            const asked = { program: saved(), shown: shownStep(), table: true, show: colors() }
            exact = await fullSide().call('exact', asked, { signal: exactRun.signal })
            renderResults()
          } catch (error) {
            if (!wasStopped(error)) problem(messageOf(error))
          }
          quality()
        }),
      )
    el('report').textContent = report
    el('report-box').hidden = !report
    // Lines that start with CHECK say what a person should look at. Others name a choice that the
    // library made, with the setting that changes it.
    const advice = report.split('\n').flatMap((line) => {
      const check = /^\s*CHECK:?\s*(.*)$/u.exec(line)?.[1]
      const text = check ?? line
      const [, step = '', key = ''] = /^Step (\d+) .* Set "(\w+)"/u.exec(text) ?? []
      return check || key ? [{ text, check: check !== undefined, step: Number(step), key }] : []
    })
    el('checks').replaceChildren(
      ...advice.map(({ text, check, step, key }) => {
        const own = key && button(`Set ${words(key)}`, () => steps.setSetting(step, key))
        return h('li', { class: check ? 'check-line' : '' }, text, own)
      }),
      ...changes.map(({ message }) => h('li', {}, message)),
    )
    renderCode()
  }
  const save = (blob: Blob, name: string) => {
    const link = h('a', { href: URL.createObjectURL(blob), download: name })
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  }
  press('table-csv', () => save(new Blob([table.text('csv')], { type: 'text/csv' }), 'table.csv'))
  press('table-json', () =>
    save(new Blob([table.text('json')], { type: 'application/json' }), 'table.json'),
  )

  // The code.
  const language = byId('language', HTMLSelectElement)
  const kind = byId('code-kind', HTMLSelectElement)
  /** In the inspector the code follows the page until a person chooses what it does. */
  let follows = page === 'inspect'
  function renderCode() {
    const id = isLanguage(language.value) ? language.value : 'browser'
    const wantsOutput = page === 'convert' || !same(recipe, firstRecipe)
    const shows = Object.keys(showIn(show)).length > 0 && lastKind() === 'values'
    const inputs = place?.inputs.map(({ name }) => name) ?? []
    const wants = {
      table: measures(),
      name: opened?.name ?? 'photo.jpg',
      ...(wantsOutput || shows ? { recipe: fullRecipe() } : {}),
      ...(inputs.length ? { inputs } : {}),
      ...(opened?.companions.length ? { companions: opened.companions } : {}),
    }
    if (follows) {
      const plain = !program.steps.length && !Object.keys(program.open).length
      kind.value = points.length || plain ? 'facts' : 'result'
    }
    const facts = kind.value === 'facts' && id !== 'json'
    const library = exact?.program.library
    el('code').textContent = facts
      ? factsText(id, program, wants, points)
      : textOf(id, program, wants, typeof library === 'string' ? library : undefined)
    kind.disabled = id === 'json'
    el('code-note').textContent =
      id === 'json'
        ? program.steps.length || !wants.recipe
          ? 'Run it with run(file, program), or paste it on this page.'
          : 'Run it with convert(file, recipe), or paste it on this page.'
        : id === 'command'
          ? 'Needs Node.js. Put the file into the folder where you run it.'
          : 'First run npm install purejsimage.'
  }
  language.addEventListener('change', renderCode)
  kind.addEventListener('change', () => {
    follows = false
    renderCode()
  })

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }
  const copyCode = press('copy-code', async () => {
    const done = await copy(el('code').textContent ?? '')
    if (!done) getSelection()?.selectAllChildren(el('code'))
    flash(copyCode, done ? 'Copied' : 'Press Ctrl+C')
  })
  function flash(element: HTMLButtonElement, text: string) {
    const before = element.dataset.label ?? element.textContent ?? ''
    element.dataset.label = before
    element.textContent = text
    say(text)
    setTimeout(() => {
      element.textContent = before
    }, 1600)
  }

  // Links.
  const link = async () => {
    const { address } = place ?? {}
    const shared: Shared = {
      program,
      ...(sample ? { sample: sample.id } : {}),
      ...(address?.startsWith('https:') && !sample ? { address } : {}),
      ...(page === 'convert' || !same(recipe, firstRecipe) || Object.keys(show).length
        ? { recipe: { ...recipe, ...showIn(show) } }
        : {}),
    }
    return new URL(`${location.pathname}${await writeLink(shared)}`, location.origin).href
  }
  const linkText = byId('link-text', HTMLInputElement)
  const copyLink = press('copy-link', async () => {
    const text = await link()
    history.replaceState(null, '', text)
    const done = await copy(text)
    linkText.hidden = done
    linkText.value = text
    if (!done) linkText.select()
    flash(copyLink, done ? 'Link copied' : 'Copy the link below')
  })
  /** An address that no longer matches the page would mislead. */
  function forgetLink() {
    linkText.hidden = true
    // An address such as #crop belongs to the text around the app.
    if (location.hash.includes('=')) history.replaceState(null, '', location.pathname)
  }

  /** Take over a program. It runs on the open file, or waits until the person chooses one. */
  function use(shared: Shared, { keepOpen = false } = {}) {
    const { recipe: given } = shared
    const { palette, range, ...others } = given ?? {}
    const [low, high] = Array.isArray(range) ? range.map(Number) : []
    show = {
      ...(palette === 'viridis' ||
      palette === 'magma' ||
      palette === 'plasma' ||
      palette === 'inferno'
        ? { palette }
        : {}),
      ...(low !== undefined && high !== undefined && low < high ? { range: [low, high] } : {}),
    }
    if (Object.keys(others).length) recipe = others
    else if (given || !keepOpen) recipe = firstRecipe
    const own = Object.keys(shared.program.open).length > 0
    program = { ...shared.program, open: keepOpen && !own ? program.open : shared.program.open }
    step = program.steps.length
    final = true
    output.reset()
    renderAll()
  }

  function offer(shared: Shared) {
    use(shared)
    linked = shared
    const { sample: id, address } = shared
    const known = id === undefined ? undefined : samples[id]
    const box = el('linked')
    const actions: HTMLElement[] = []
    if (id !== undefined && known)
      actions.push(
        button(`Run it on “${known.title}”`, () => void startSample(id, shared), {
          class: 'primary',
        }),
      )
    if (address)
      actions.push(
        button('Open the address', () => void openAddress(address), {
          class: known ? '' : 'primary',
        }),
      )
    box.replaceChildren(
      h('h2', {}, 'This link holds a program'),
      h(
        'p',
        {},
        `${program.steps.length ? plural(program.steps.length, 'step') : 'Settings for a new file'}. Nothing has run yet. Choose what to run it on.`,
      ),
      ...(address ? [h('p', { class: 'address-text' }, address)] : []),
      h('div', { class: 'row' }, ...actions),
    )
    box.hidden = false
    opener(true)
    say('This link holds a program. Nothing has run yet.')
  }

  function loadText(text: string) {
    const from = text.trim()
    const hash = from.indexOf('#')
    return from.startsWith('{') || hash < 0 ? parseShared(from) : readLink(from.slice(hash))
  }
  async function load(shared: Shared | Promise<Shared>) {
    try {
      const value = await shared
      if (!runnable()) return offer(value)
      use(value, { keepOpen: true })
      keep()
      forgetLink()
      refresh()
      say(`Loaded ${plural(program.steps.length, 'step')}.`)
    } catch (error) {
      problem(messageOf(error))
    }
  }
  press('load', () => {
    const { value } = byId('load-text', HTMLTextAreaElement)
    void load(Promise.resolve().then(() => loadText(value)))
  })
  press('save-look', async () => {
    if (!runnable()) return problem('Open a file first.')
    try {
      const { blob } = await fullSide().call('look', { program: saved() })
      save(blob, 'steps.png')
    } catch (error) {
      problem(messageOf(error))
    }
  })

  // The output panel.
  const output = createOutput(el('panel-output'), {
    change(next, isMoving) {
      recipe = next
      clearDownload()
      renderCode()
      if (isMoving) return
      keep()
      forgetLink()
      if (keepsValues(recipe.format) && showConverted) {
        showConverted = false
        refresh()
      } else outputSoon()
    },
    showResult(on) {
      showConverted = on
      if (on) void showNew()
      else refresh()
    },
    suggest(next) {
      const { palette: _palette, range: _range, ...others } = next
      const { program: chosen, recipe: rest } = sharedOfRecipe(others)
      program = { ...program, open: { ...program.open, ...chosen.open } }
      recipe = rest
      output.reset()
      renderAll()
      changed({ structure: true })
    },
    async drawRegion() {
      showConverted = false
      const before = step
      step = 0
      const area = await draw()
      step = before
      if (!area) return
      recipe = { ...recipe, region: { ...area } }
      showConverted = page === 'convert'
      output.reset()
      keep()
      refresh()
    },
    async results() {
      try {
        const { files } = await fullSide().call('results', { program: saved() })
        for (const { name, blob } of files) save(blob, name)
      } catch (error) {
        problem(messageOf(error))
      }
    },
  })
  function renderOutput(isBusy = busy) {
    const { image, byteLength } = opened?.inspection ?? {}
    const { width, height } = dataset() ?? {}
    const source = image
      ? { width: image.displayWidth, height: image.displayHeight }
      : width && height
        ? { width, height }
        : undefined
    const { outputs } = program
    output.render({
      recipe,
      steps: program.steps.length > 0,
      values: lastKind() === 'values',
      busy: isBusy && !!opened,
      shown: showConverted,
      name: opened?.name ?? '',
      outputs: outputs ? Object.keys(outputs) : [],
      ...(byteLength ? { before: byteLength } : {}),
      ...(source ? { source } : {}),
      ...(converted ? { converted } : {}),
      ...(convertProblem ? { problem: convertProblem.message } : {}),
      ...(convertProblem?.suggested ? { suggested: convertProblem.suggested } : {}),
    })
  }

  // The facts and the points.
  function setPoints(next: readonly Pixel[]) {
    points = next
    readings = []
    viewer.points(points)
    const show = () => {
      if (!updatePoints(el('panel-facts'), points, readings)) renderPanels()
    }
    show()
    renderCode()
    if (!points.length) return
    live.call('points', { open: program.open, points }).then(
      (answer) => {
        if (points !== next) return
        readings = answer.points
        show()
      },
      (error: unknown) => problem(messageOf(error)),
    )
  }
  function movePoint(at: Pixel) {
    const far = points.map(({ x, y }) => Math.hypot(x - at.x, y - at.y))
    const nearest = far.indexOf(Math.min(...far))
    setPoints(points.map((old, i) => (i === nearest ? at : old)))
  }
  function renderPanels() {
    if (opened) {
      const now = dataset()
      renderFacts(
        el('panel-facts'),
        {
          opened,
          points,
          readings,
          incomplete: !!sample?.from.incomplete,
          local: !sample && !place?.address,
          ...(now ? { dataset: now } : {}),
          ...(sample ? { credit: sample.from.credit } : {}),
        },
        {
          addFiles: () => byId('pick-more', HTMLInputElement).click(),
          complete: () => void startSample('apple'),
          setPoints,
          setPlace: (i, axis, value) =>
            setPoints(points.map((old, j) => (j === i ? { ...old, [axis]: value } : old))),
          copy,
        },
      )
      if (gallery)
        el('panel-facts').prepend(button('Back to all files', () => openGallery(gallery?.page)))
    } else
      el('panel-facts').replaceChildren(
        h('p', { class: 'hint' }, 'The format, the size, the axes and the units appear here.'),
      )
    renderOutput()
  }
  function renderFile() {
    el('file-name').textContent = opened?.name ?? 'No file yet'
    el('file-facts').textContent = opened ? lineOf(opened, dataset()) : ''
    copyLink.disabled = !opened && !program.steps.length
  }
  function renderWhich() {
    const { length } = program.steps
    el('which').hidden = !length
    el('show-step').setAttribute('aria-pressed', String(!final))
    el('show-last').setAttribute('aria-pressed', String(final))
  }
  press('show-step', () => look(false))
  press('show-last', () => look(true))
  function renderAll() {
    renderFile()
    renderWhich()
    renderSteps()
    renderPanels()
    renderCode()
    renderResults()
  }

  // Files.
  function opener(open: boolean) {
    el('start').hidden = !open
    byId('open', HTMLButtonElement).setAttribute('aria-expanded', String(open))
  }
  press('open', () => {
    const hidden = el('start').hidden !== false
    opener(hidden)
    if (hidden) el('choose-files').focus()
  })

  function forgetFile() {
    openRun.abort(new DOMException('Another file came', 'AbortError'))
    openRun = new AbortController()
    pace.stop()
    stopFull()
    warm = undefined
    busy = true
    opened = undefined
    results = new Map()
    exact = undefined
    converted = undefined
    convertProblem = undefined
    points = []
    readings = []
    columns = []
    viewer.points([])
    viewer.mark([])
    display(undefined)
    el('gallery').hidden = true
    problem(undefined)
    return openRun.signal
  }

  interface Start {
    readonly dataset?: number
    /** A program that came with the file. Without it, the present steps stay. */
    readonly shared?: Shared
    readonly points?: readonly Pixel[]
  }
  async function openPlace(next: Place | undefined, start: Start = {}) {
    if (!next) return
    const signal = forgetFile()
    place = next
    opener(false)
    el('wait').hidden = false
    try {
      const waiting = start.shared ?? linked
      const wanted = start.dataset ?? waiting?.program.open.dataset
      const ask = { ...next, ...(typeof wanted === 'number' ? { dataset: wanted } : {}) }
      const answer = await live.call('open', ask, { signal })
      opened = answer
      if (full) await full.call('open', ask, { signal })
      linked = undefined
      el('linked').hidden = true
      if (waiting) use(waiting)
      if (keepsValues(recipe.format)) showConverted = false
      // A program that names its own plane keeps it.
      const own = Object.keys(program.open).length > 0 && waiting !== undefined
      program = { ...program, open: own ? program.open : answer.open }
      step = Math.min(step, program.steps.length)
      kept = { program, recipe, show }
      past.length = 0
      future.length = 0
      renderAll()
      keep()
      if (start.points) setPoints(start.points)
      if (page === 'playground' && waiting && recipe !== firstRecipe) tab('output')
      if (!runnable()) {
        tab('facts')
        problem(answer.inspection.message)
        return finish(answer.inspection.message ?? 'This file needs a choice first.')
      }
      refresh()
    } catch (error) {
      if (wasStopped(error)) return
      problem(messageOf(error))
      finish(messageOf(error))
      opener(true)
    } finally {
      if (!signal.aborted) el('wait').hidden = true
    }
  }

  async function openFiles(files: readonly LocalFile[]) {
    const [first] = files
    if (!first) return
    if (files.length === 1) {
      const shared = await sharedIn(first.input)
      if (shared) return load(shared)
      sample = undefined
      gallery = undefined
      return openPlace({ files, primary: first.name, inputs: [] })
    }
    sample = undefined
    await openMany({ files, primary: first.name, inputs: [] })
  }
  /** A program as JSON, or a picture that carries one. */
  async function sharedIn(file: File) {
    if (/\.json$/iu.test(file.name) && file.size < 1_000_000) return parseShared(await file.text())
    return programIn(file)
  }
  async function openMany(next: Place, start: Start = {}) {
    const signal = forgetFile()
    place = next
    opener(false)
    el('wait').hidden = false
    try {
      const inventory = await live.call('scan', next, { signal })
      const [only] = inventory.entries
      if (inventory.entries.length === 1 && only) {
        gallery = undefined
        return await openPlace({ ...next, primary: only.primary }, start)
      }
      gallery = { inventory, place: next, page: 0, hiddenFiles: lacksZarrFiles(next.files) }
      openGallery()
    } catch (error) {
      if (wasStopped(error)) return
      problem(messageOf(error))
      finish(messageOf(error))
      opener(true)
    } finally {
      if (!signal.aborted) el('wait').hidden = true
    }
  }
  function openGallery(at = 0) {
    if (!gallery) return
    const signal = forgetFile()
    gallery = { ...gallery, page: at }
    const box = el('gallery')
    box.hidden = false
    renderAll()
    renderGallery(box, gallery, live, signal, {
      open: (primary) => void openPlace(gallery && { ...gallery.place, primary }),
      turn: openGallery,
    })
    el('wait').hidden = true
    finish(`${plural(gallery.inventory.entries.length, 'image')} in this folder.`)
  }

  async function startSample(id: string, shared?: Shared) {
    const from = samples[id]
    if (!from) return problem('This example does not exist.')
    const signal = forgetFile()
    opener(false)
    el('wait').hidden = false
    try {
      const next = await from.place(signal)
      sample = { id, from }
      gallery = undefined
      showConverted = from.output ?? page === 'convert'
      if (from.folder) return await openMany(next)
      const own: Shared = {
        program: programOfSample(from),
        ...(from.recipe ? { recipe: from.recipe } : {}),
      }
      const more = from.points ? { points: from.points } : {}
      const start = { shared: shared ?? own, ...more }
      await (next.files.length > 1 ? openMany(next, start) : openPlace(next, start))
    } catch (error) {
      if (wasStopped(error)) return
      problem(messageOf(error))
      finish(messageOf(error))
      opener(true)
    } finally {
      if (!signal.aborted) el('wait').hidden = true
    }
  }
  async function openAddress(address: string) {
    const url = URL.parse(address)
    if (!url || !/^https?:$/u.test(url.protocol))
      return problem('Use an address that starts with https://.')
    sample = undefined
    gallery = undefined
    await openPlace({ files: [], primary: '', address: url.href, inputs: [] })
  }

  async function attempt(work: () => Promise<unknown>) {
    try {
      await work()
    } catch (error) {
      problem(messageOf(error))
    }
  }
  const pick = (
    from: string | undefined,
    to: string,
    then: (files: readonly LocalFile[]) => Promise<unknown>,
  ) => {
    const input = byId(to, HTMLInputElement)
    if (from) press(from, () => input.click())
    input.addEventListener('change', () => {
      const files = [...(input.files ?? [])]
      input.value = ''
      if (files.length) void attempt(async () => then(chosen(files)))
    })
  }
  pick('choose-files', 'pick-files', openFiles)
  pick('choose-folder', 'pick-folder', openFiles)
  pick(undefined, 'pick-more', (files) => {
    const old = place?.files ?? []
    const names = new Set(files.map(({ name }) => name))
    return openFiles([...old.filter(({ name }) => !names.has(name)), ...files])
  })
  el('choose-folder').hidden = !('webkitdirectory' in byId('pick-folder', HTMLInputElement))
  byId('address-form', HTMLFormElement).addEventListener('submit', (event) => {
    event.preventDefault()
    void openAddress(byId('address', HTMLInputElement).value)
  })
  for (const item of app.querySelectorAll<HTMLButtonElement>('[data-sample]'))
    item.addEventListener('click', () => void startSample(item.dataset.sample ?? ''))
  app.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    app.classList.add('drag')
  })
  app.addEventListener('dragleave', ({ relatedTarget }) => {
    if (!(relatedTarget instanceof Node) || !app.contains(relatedTarget))
      app.classList.remove('drag')
  })
  app.addEventListener('drop', (event) => {
    app.classList.remove('drag')
    const { dataTransfer } = event
    if (!dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    const files = dropped(dataTransfer)
    void attempt(async () => openFiles(await files))
  })

  // Panels.
  const sides = ['code', 'output', 'facts']
  const [medium, wide] = [760, 1180].map((width) => matchMedia(`(min-width: ${width}px)`))
  /** The tabs that this screen has, and the open one. Large screens show steps and table always. */
  function tabsNow() {
    const { tab: own = '', side = '' } = app.dataset
    if (wide?.matches) return { all: sides, now: side }
    if (medium?.matches)
      return { all: ['results', ...sides], now: own === 'steps' ? 'results' : own }
    return { all: ['steps', 'results', ...sides], now: own }
  }
  function tab(id: string, focus = false) {
    app.dataset.tab = id
    if (sides.includes(id)) app.dataset.side = id
    renderTabs(focus)
    if (id !== 'output') return
    renderOutput()
    if (runnable() && !converted) outputSoon()
  }
  function renderTabs(focus = false) {
    const { now } = tabsNow()
    for (const item of el('tabs').querySelectorAll('button')) {
      const own = item.dataset.tab === now
      item.setAttribute('aria-selected', String(own))
      item.tabIndex = own ? 0 : -1
      if (own && focus) item.focus()
    }
  }
  el('tabs').addEventListener('click', ({ target }) => {
    const id = target instanceof Element ? target.closest('button')?.dataset.tab : undefined
    if (id) tab(id)
  })
  el('tabs').addEventListener('keydown', ({ key }) => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[key]
    if (!by) return
    const { all, now } = tabsNow()
    tab(all[(all.indexOf(now) + by + all.length) % all.length] ?? now, true)
  })
  for (const width of [medium, wide]) width?.addEventListener('change', () => renderTabs())

  press('zoom-in', () => viewer.zoom(1.5))
  press('zoom-out', () => viewer.zoom(1 / 1.5))
  press('zoom-fit', () => {
    viewer.showAll()
    quality()
  })
  press('zoom-one', () => viewer.actualSize())
  document.addEventListener('keydown', (event) => {
    const { target, key, ctrlKey, metaKey, shiftKey, altKey } = event
    if (altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
      const own = target instanceof Element ? target.closest('.step') : null
      const tools = own?.querySelectorAll<HTMLButtonElement>('.step-tools button')
      if (!tools) return
      event.preventDefault()
      tools[key === 'ArrowUp' ? 0 : 1]?.click()
    }
    const typing = target instanceof Element && target.closest('input:not([type=range]), textarea')
    if (typing || !(ctrlKey || metaKey) || key.toLowerCase() !== 'z') return
    event.preventDefault()
    travel(shiftKey ? future : past, shiftKey ? past : future)
  })

  // Programs from outside: a person's script or an agent.
  const failure = () => {
    const failed = Array.from(results.values()).find(({ error }) => error !== undefined)
    if (failed) return { error: `Step ${failed.step}, ${failed.block}: ${failed.error}` }
    const text = el('problem').textContent
    return text ? { error: text } : {}
  }
  const report = (): ReturnType<Agent['report']> => ({
    status: busy ? 'running' : opened ? 'ready' : 'no file',
    ...(opened ? { file: opened.name } : {}),
    program: saved(),
    ...(exact ? { filled: exact.program, exact: exact.exact, text: exact.report } : {}),
    ...(exact?.table ? { table: JSON.parse(table.text('json')) as unknown } : {}),
    ...failure(),
  })
  const idle = () =>
    new Promise<void>((resolve) => {
      if (busy) settled.push(resolve)
      else resolve()
    })
  offerAgent({
    blocks: () => blocks,
    samples: () => Object.entries(samples).map(([id, { title }]) => ({ id, title })),
    async run(shared) {
      if (shared.sample) await startSample(shared.sample, shared)
      else if (runnable()) {
        use(shared, { keepOpen: true })
        keep()
        refresh()
      } else {
        offer(shared)
        throw new Error('Open a file first, or name a sample: run({ steps, sample: "galaxy" }).')
      }
      await idle()
      return report()
    },
    report,
    link,
  })

  // The start.
  /** Turn on the buttons, and give back the one that a person has already pressed. */
  function ready() {
    app.dataset.ready = ''
    for (const item of app.querySelectorAll<HTMLButtonElement>('[data-late]')) item.disabled = false
    const early = app.querySelector<HTMLButtonElement>('button[aria-busy]')
    early?.removeAttribute('aria-busy')
    return early
  }
  async function begin() {
    renderTabs()
    renderAll()
    ;({ blocks } = await live.call('describe', {}))
    // A block that is missing hides its demonstration.
    for (const item of app.querySelectorAll<HTMLButtonElement>('[data-sample]')) {
      const { steps: needed = [] } = samples[item.dataset.sample ?? ''] ?? {}
      const names = needed.flatMap((one) => Object.keys(one).filter((key) => key !== 'name'))
      item.hidden = names.some((name) => !describe(name))
    }
    const early = ready()
    if (early) return early.click()
    // Files that came in the meantime stay.
    if (busy || opened) return renderAll()
    await followLink(true)
  }
  async function followLink(first = false) {
    const { hash } = location
    if (holdsProgram(hash)) {
      try {
        offer(await readLink(hash))
      } catch (error) {
        problem(messageOf(error))
        opener(true)
      }
      return
    }
    const { start } = app.dataset
    if (start && first) {
      const shared = parseShared(start)
      return startSample(shared.sample ?? '', shared)
    }
    if (page !== 'playground') return
    // Another part of the page, such as the skip link, keeps the open file.
    if (!hash.includes('=')) return first ? startSample('galaxy') : undefined
    // Links of the page that was here before.
    try {
      await startSample('landscape', { program: emptyProgram, recipe: recipeOfHash(hash) })
      tab('output')
    } catch (error) {
      problem(`This settings link does not work. ${messageOf(error)}`)
      opener(true)
    }
  }
  addEventListener('hashchange', () => void followLink())
  begin().catch((error: unknown) => {
    problem(messageOf(error))
    ready()
  })
}
