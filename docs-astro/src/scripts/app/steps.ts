// The list of steps on the left. Every block gets its controls from its description.
import type { BlockDescription } from 'purejsimage/blocks'
import { controlsOf, startValues } from './controls.ts'
import { button, h, iconButton } from './dom.ts'
import { type ImageChoice, type Surroundings, startOf } from './fields.ts'
import { createHistogram, type HistogramView } from './histogram.ts'
import { firstSentence, short, shown, type Unit, words } from './numbers.ts'
import { isValues, type Json, type Program, type Step, same, type Values } from './program.ts'
import type { Picture, StepResult } from './protocol.ts'

/** What the page knows about the opened image. */
export interface SourceFacts {
  readonly width?: number
  readonly height?: number
  readonly channels?: number
  readonly unit?: string
}

export interface StepsEvents {
  /** `structure` is true when other controls are needed. */
  change(program: Program, options: { moving?: boolean; structure?: boolean }): void
  choose(step: number): void
  addFile(): Promise<string | undefined>
  unitFor(low: number, high: number): Unit
}

export interface StepsState {
  readonly program: Program
  readonly blocks: readonly BlockDescription[]
  /** The step whose controls are open. 0 is the opened image. */
  readonly open: number
  readonly results: ReadonlyMap<number, StepResult>
  readonly source: SourceFacts
  /** Names of the other files. */
  readonly files: readonly string[]
  /** Columns that the exact table has. */
  readonly columns: readonly string[]
}

const brief = (value: Json): string => {
  if (typeof value === 'number') return short(value)
  if (typeof value === 'string') return value
  if (isValues(value) && 'steps' in value) return 'a program'
  if (isValues(value))
    return Object.entries(value)
      .map(([key, item]) => `${words(key)} ${brief(item)}`)
      .join(' ')
  return Array.isArray(value) ? value.map(brief).join(', ') : String(value)
}
export const summaryOf = (values: Values) =>
  Object.entries(values)
    .map(([key, value]) => `${words(key)} ${brief(value)}`)
    .join(', ')

export function drawSmall(canvas: HTMLCanvasElement, bitmap: ImageBitmap | undefined) {
  const context = canvas.getContext('2d')
  if (!context) return
  context.clearRect(0, 0, canvas.width, canvas.height)
  if (!bitmap) return
  const scale = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height)
  const [width, height] = [bitmap.width * scale, bitmap.height * scale]
  context.drawImage(bitmap, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
}

interface Card {
  readonly thumb: HTMLCanvasElement
  readonly told: HTMLElement
  readonly live: HTMLElement
  histogram?: HistogramView
}

export function createSteps(list: HTMLOListElement, events: StepsEvents) {
  let state: StepsState | undefined
  let cards: Card[] = []

  const stepAt = (step: number) => state?.program.steps[step - 1]
  const describe = (block: string) => state?.blocks.find(({ name }) => name === block)

  function edit(step: number, change: (step: Step) => Step, options = {}) {
    if (!state) return
    const { program } = state
    const steps = program.steps.map((item, i) => (i === step - 1 ? change(item) : item))
    events.change({ ...program, steps }, options)
  }

  /** What the step at this place receives. */
  function around(step: number): Surroundings {
    const { source, results, program, files, columns } = state ?? {
      source: {},
      results: new Map<number, StepResult>(),
      program: { steps: [] },
      files: [],
      columns: [],
    }
    const { histogram } = results.get(step) ?? {}
    const range = histogram
      ? { low: histogram.low, high: histogram.low + histogram.step * histogram.counts.length }
      : undefined
    const images: ImageChoice[] = [
      { value: 'source', label: 'The opened image' },
      ...program.steps
        .slice(0, step - 1)
        .flatMap(({ name, block }, i) =>
          name ? [{ value: name, label: `${name} (step ${i + 1}, ${block})` }] : [],
        ),
      ...files.map((file) => ({ value: { open: { file } }, label: `File ${file}` })),
    ]
    return {
      ...source,
      ...(range ? { samples: { ...range, unit: events.unitFor(range.low, range.high) } } : {}),
      images,
      columns,
      async addFile() {
        const file = await events.addFile()
        return file === undefined ? undefined : { open: { file } }
      },
    }
  }

  function move(step: number, by: number) {
    if (!state) return
    const steps = [...state.program.steps]
    const [item] = steps.splice(step - 1, 1)
    if (item) steps.splice(step - 1 + by, 0, item)
    events.change({ ...state.program, steps }, { structure: true })
    events.choose(step + by)
    focusStep(step + by)
  }

  function remove(step: number) {
    if (!state) return
    const steps = state.program.steps.filter((_, i) => i !== step - 1)
    events.change({ ...state.program, steps }, { structure: true })
    events.choose(Math.min(step, steps.length))
    focusStep(Math.min(step, steps.length))
  }

  function focusStep(step: number) {
    const name = list.querySelector(`[data-step="${step}"] .step-name`)
    if (name instanceof HTMLElement) name.focus({ preventScroll: true })
  }

  /** The step with its controls. */
  function body(step: number, item: Step, card: Card) {
    const description = describe(item.block)
    const box = h('div', { class: 'step-body', id: `step-${step}-body` })
    if (description) {
      const place = around(step)
      const { purpose, parameters } = description
      box.append(h('p', { class: 'purpose', title: purpose }, firstSentence(purpose)))
      const { samples } = place
      if (samples) {
        const histogram = createHistogram(samples.unit, (limit, value, moving) =>
          edit(step, (now) => ({ ...now, values: { ...now.values, [limit]: value } }), {
            moving,
            // A rule that found the number becomes a number, and gets a slider.
            structure: !moving || typeof stepAt(step)?.values[limit] !== 'number',
          }),
        )
        card.histogram = histogram
        box.append(histogram.element)
      }
      if (Object.keys(parameters.properties).length || parameters.additionalProperties)
        box.append(
          controlsOf(`step-${step}`, description, item.values, place, (values, moving) => {
            const shape = (next: Values) =>
              Object.entries(next).map(([key, value]) => [key, typeof value, isValues(value)])
            edit(step, (now) => ({ ...now, values }), {
              moving,
              structure: !moving && !same(shape(values), shape(item.values)),
            })
          }),
        )
    } else box.append(h('p', { class: 'hint' }, `There is no block "${item.block}".`))
    const name = h('input', {
      id: `step-${step}-name`,
      type: 'text',
      value: item.name ?? '',
      placeholder: 'none',
      autocomplete: 'off',
      spellcheck: 'false',
    })
    name.addEventListener('change', () => {
      const text = name.value.trim()
      edit(step, ({ block, values }) => ({ block, values, ...(text ? { name: text } : {}) }), {
        structure: true,
      })
    })
    box.append(
      card.live,
      h(
        'div',
        { class: 'field name-field' },
        h('div', { class: 'field-head' }, h('label', { for: name.id }, 'Name for later steps')),
        name,
      ),
    )
    return box
  }

  function render(next: StepsState, first: HTMLElement) {
    state = next
    cards = []
    const { program, open } = next
    const items = [undefined, ...program.steps].map((item, step) => {
      const thumb = h('canvas', { class: 'thumb', width: 104, height: 78, 'aria-hidden': 'true' })
      const told = h('small', { class: 'told' })
      const card: Card = { thumb, told, live: h('div', { class: 'live' }) }
      cards.push(card)
      const own = step === open
      const name = button(
        h(
          'span',
          { class: 'step-label' },
          h('strong', {}, item ? item.block : 'Opened image'),
          item?.name && h('em', {}, item.name),
          told,
        ),
        () => events.choose(step),
        {
          class: 'step-name',
          'aria-expanded': String(own),
          'aria-label': item ? `Step ${step}, ${item.block}` : 'Opened image',
        },
      )
      const tools = item && [
        iconButton('up', `Move step ${step} up`, () => move(step, -1), { disabled: step === 1 }),
        iconButton('down', `Move step ${step} down`, () => move(step, 1), {
          disabled: step === program.steps.length,
        }),
        iconButton('close', `Remove step ${step}`, () => remove(step)),
      ]
      const head = h(
        'div',
        { class: 'step-head' },
        h('span', { class: 'step-number', 'aria-hidden': 'true' }, String(step)),
        thumb,
        name,
        h('div', { class: 'step-tools' }, ...(tools ?? [])),
      )
      return h(
        'li',
        { class: own ? 'step open' : 'step', 'data-step': step },
        head,
        own && (item ? body(step, item, card) : first),
      )
    })
    list.replaceChildren(...items)
    update(next)
  }

  /** New pictures and numbers. The controls stay as they are, also under a moving hand. */
  function update(next: StepsState) {
    state = next
    for (const [step, card] of cards.entries()) {
      const result = next.results.get(step)
      const item = stepAt(step)
      const row = list.children[step]
      row?.classList.toggle('failed', !!result?.error)
      const settings = item ? summaryOf(item.values) : ''
      card.told.textContent = result?.error ? 'Failed' : settings
      if (result?.small) drawSmall(card.thumb, result.small)
      else if (!result && step > 0) drawSmall(card.thumb, undefined)
      if (step !== next.open || !item) continue
      if (result?.histogram) {
        if (!card.histogram && !result.error) {
          // The first run brings the values that the sliders need.
          render(next, h('div'))
          return
        }
        card.histogram?.update(result.histogram, { ...item.values, ...result.used })
      }
      card.live.replaceChildren(...liveOf(step, item, result))
    }
  }

  /** What was found in the image, and what went wrong. */
  function liveOf(step: number, { values }: Step, result: StepResult | undefined) {
    if (!result) return []
    const { histogram, found, used, notes, error } = result
    const unit = histogram
      ? events.unitFor(histogram.low, histogram.low + histogram.step * histogram.counts.length)
      : { name: '', factor: 1 }
    const chosen = found.flatMap((key) => {
      const value = used[key]
      if (typeof value !== 'number' || same(values[key], value)) return []
      return [
        h(
          'p',
          { class: 'chosen' },
          h('span', {}, `Found ${words(key)} ${shown(value, unit)}`),
          button('Use this number', () =>
            edit(step, (now) => ({ ...now, values: { ...now.values, [key]: value } }), {
              structure: true,
            }),
          ),
        ),
      ]
    })
    return [
      error && h('p', { class: 'problem', role: 'alert' }, error),
      ...chosen,
      ...notes.map((note) => h('p', { class: 'hint' }, note)),
    ].filter((item) => item instanceof HTMLElement)
  }

  return {
    render,
    update,
    focusStep,
    /** Give a setting that the library chose a value of its own, and show it. */
    setSetting(step: number, key: string) {
      const item = stepAt(step)
      const schema = item && describe(item.block)?.parameters.properties[key]
      if (!schema) return
      const value = startOf(schema, key, around(step))
      edit(step, (now) => ({ ...now, values: { ...now.values, [key]: value } }), {
        structure: true,
      })
      events.choose(step)
      document.getElementById(`step-${step}-${key}`)?.focus()
    },
    /** Values for a new step after `step`. */
    startOf: (description: BlockDescription, step: number) =>
      startValues(description, around(step + 1)),
  }
}

const kindNames: Readonly<Record<Picture['kind'], string>> = {
  color: 'colors',
  values: 'values',
  mask: 'a mask',
  labels: 'numbered objects',
}

/** The list of blocks behind "Add a step". */
export function createPicker(
  holder: HTMLElement,
  search: HTMLInputElement,
  add: (description: BlockDescription) => void,
) {
  let blocks: readonly BlockDescription[] = []
  let kind: Picture['kind'] | undefined
  const items = () => Array.from(holder.querySelectorAll('button'))

  function fill() {
    const wanted = search.value.trim().toLowerCase()
    const matches = ({ name, otherNames, purpose }: BlockDescription) =>
      [name, ...otherNames, purpose].some((text) => text.toLowerCase().includes(wanted))
    const place = ({ name, otherNames }: BlockDescription) =>
      name.toLowerCase().startsWith(wanted)
        ? 0
        : otherNames.some((text) => text.toLowerCase().startsWith(wanted))
          ? 1
          : 2
    const found = blocks.filter(matches).sort((a, b) => (wanted ? place(a) - place(b) : 0))
    holder.replaceChildren(
      ...found.map((block) => {
        const fits = !kind || block.accepts.includes(kind)
        const why = `Needs ${block.accepts.map((item) => kindNames[item]).join(' or ')}. The picture before it holds ${kind ? kindNames[kind] : 'nothing'}.`
        return button(
          h(
            'span',
            {},
            h('strong', {}, words(block.name)),
            h('small', {}, fits ? firstSentence(block.purpose) : why),
          ),
          () => fits && add(block),
          { 'aria-disabled': fits ? undefined : 'true' },
        )
      }),
      ...(found.length ? [] : [h('p', { class: 'hint' }, 'No block has this name.')]),
    )
  }
  search.addEventListener('input', fill)
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      items()
        .find((item) => item.getAttribute('aria-disabled') !== 'true')
        ?.click()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      items()[0]?.focus()
    }
  })
  holder.addEventListener('keydown', (event) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (!by) return
    event.preventDefault()
    const all = items()
    const at = all.findIndex((item) => item.matches(':focus')) + by
    if (at < 0) search.focus()
    else all[at]?.focus()
  })
  return {
    show(next: readonly BlockDescription[], before: Picture['kind'] | undefined) {
      blocks = next
      kind = before
      search.value = ''
      fill()
    },
  }
}
