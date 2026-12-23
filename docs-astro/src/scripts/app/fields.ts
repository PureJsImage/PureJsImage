// Controls for the parameters of a block, made from its description. No block is named here.
import { h, iconButton, option } from './dom.ts'
import { type Unit, words } from './numbers.ts'
import { isValues, type Json, same, type Values } from './program.ts'

export interface ImageChoice {
  readonly value: Json
  readonly label: string
}

/** What the page knows about the picture that a step receives. */
export interface Surroundings {
  readonly width?: number
  readonly height?: number
  /** Values per pixel. */
  readonly channels?: number
  /** The samples that the step reads. */
  readonly samples?: { readonly low: number; readonly high: number; readonly unit: Unit }
  /** Images that a parameter can name. */
  readonly images: readonly ImageChoice[]
  /** Columns of the table before the step. */
  readonly columns: readonly string[]
  /** Ask for another file. Gives the value that names it. */
  addFile(): Promise<Json | undefined>
}

/** `moving` is true while a hand is on the slider. */
export type SetValue = (value: Json | undefined, moving?: boolean) => void

export interface Field {
  readonly id: string
  readonly key: string
  readonly schema: Values
  readonly value: Json | undefined
  readonly set: SetValue
  readonly around: Surroundings
}

const items = (value: Json | undefined): readonly Json[] => (Array.isArray(value) ? value : [])
export const inside = (value: Json | undefined): Values => (isValues(value) ? value : {})
const numberOf = (value: Json | undefined) => (typeof value === 'number' ? value : undefined)

/** 1, 2 or 5 times a power of ten. */
function niceStep(rough: number) {
  const power = 10 ** Math.floor(Math.log10(rough))
  return power * (rough / power < 2 ? 1 : rough / power < 5 ? 2 : 5)
}

export interface Track {
  readonly min: number
  readonly max: number
  readonly step: number
  toValue(place: number): number
  toPlace(value: number): number
}

const places = 400

/** How a slider covers its values. Wide ranges get more room for small numbers. */
export function trackFor(low: number, high: number, integer: boolean, wide: boolean): Track {
  const start = low > 0 ? low : integer ? 1 : high / 5000
  if (!wide || low < 0 || high / start < 200) {
    const step = integer ? 1 : niceStep((high - low) / 500)
    const tidy = (value: number) => Number(value.toPrecision(6))
    return { min: low, max: high, step, toValue: tidy, toPlace: (value) => value }
  }
  const ratio = Math.log(high / start)
  return {
    min: 0,
    max: places,
    step: 1,
    toValue(place) {
      const value = start * Math.exp((ratio * place) / places)
      return integer ? Math.round(value) : Number(value.toPrecision(3))
    },
    toPlace: (value) => (places * Math.log(Math.max(value, start) / start)) / ratio,
  }
}

const isSideways = (key: string) => key === 'x' || key === 'width'
const isUpright = (key: string) => key === 'y' || key === 'height'

/** Ends of the slider. A number without limits gets those of the picture, when they are known. */
function endsOf({ schema, key, around }: Field) {
  const { width, height, channels = 0, samples } = around
  const low = numberOf(schema.minimum) ?? numberOf(schema.exclusiveMinimum)
  const high = numberOf(schema.maximum)
  if (low !== undefined && high !== undefined) return { low, high, wide: true }
  if (schema.type !== 'integer')
    return low === undefined && high === undefined && samples
      ? { ...samples, wide: false }
      : undefined
  const side = isSideways(key) ? width : isUpright(key) ? height : channels - 1
  return side && side > 0 ? { low: low ?? 0, high: side, wide: false } : undefined
}

/** A slider with a number beside it. Both show the same value. */
function numberField(field: Field): HTMLElement {
  const { id, key, schema, value, set } = field
  const ends = endsOf(field)
  const { factor, name }: Unit = ends && 'unit' in ends ? ends.unit : { factor: 1, name: '' }
  const integer = schema.type === 'integer'
  const box = h('input', {
    id,
    type: 'number',
    step: integer ? 1 : 'any',
    min: numberOf(schema.minimum),
    max: numberOf(schema.maximum),
    required: true,
  })
  const write = (stored: number) => {
    box.value = String(Number((stored * factor).toPrecision(integer ? 15 : 6)))
  }
  if (typeof value === 'number') write(value)
  const row = h('div', { class: 'number' })
  box.addEventListener('change', () => {
    if (box.reportValidity()) set(Number((box.valueAsNumber / factor).toPrecision(12)))
  })
  if (ends && ends.high > ends.low) {
    const { low, high, wide } = ends
    const { min, max, step, toValue, toPlace } = trackFor(low, high, integer, wide)
    const range = h('input', { type: 'range', min, max, step: factor === 1 ? step : 'any' })
    range.setAttribute('aria-label', `${words(key)}, slider`)
    const mark = () => {
      range.setAttribute('aria-valuetext', `${box.value}${name ? ` ${name}` : ''}`)
      const share = (Number(range.value) - min) / (max - min)
      range.style.setProperty('--at', `${100 * share}%`)
    }
    const place = (stored: number) => {
      range.value = String(toPlace(stored))
      mark()
    }
    place(typeof value === 'number' ? value : low)
    const move = (moving: boolean) => {
      const next = toValue(Number(range.value))
      write(next)
      mark()
      set(next, moving)
    }
    range.addEventListener('input', () => move(true))
    range.addEventListener('change', () => move(false))
    box.addEventListener('change', () => place(box.valueAsNumber / factor))
    row.append(range)
  }
  row.append(h('span', { class: 'box' }, box, name && h('span', { class: 'unit' }, name)))
  return row
}

/** A list of ready values. */
function choiceField(
  { id, value, set }: Pick<Field, 'id' | 'value' | 'set'>,
  choices: readonly ImageChoice[],
) {
  const select = h('select', { id })
  for (const [i, item] of choices.entries())
    select.add(option(String(i), item.label, same(item.value, value)))
  if (!choices.some((item) => same(item.value, value))) select.selectedIndex = -1
  select.addEventListener('change', () => {
    const chosen = choices[Number(select.value)]
    if (chosen) set(chosen.value)
  })
  return select
}

/** For values that have no control of their own. */
function jsonField({ id, value, set }: Pick<Field, 'id' | 'value' | 'set'>) {
  const area = h('textarea', { id, rows: 3, spellcheck: 'false' })
  area.value = value === undefined ? '' : JSON.stringify(value)
  area.addEventListener('change', () => {
    try {
      const next: Json = JSON.parse(area.value)
      area.setCustomValidity('')
      set(next)
    } catch {
      area.setCustomValidity('Write this value as JSON.')
      area.reportValidity()
    }
  })
  return area
}

const isImage = (schema: Values) =>
  items(schema.anyOf).some((item) => 'steps' in inside(inside(item).properties))

/** What the numbers of a file mean, when the file does not say it. */
const kinds = ['color', 'values', 'mask', 'labels']

/** An earlier step, the opened image, another file or a program of its own. */
function imageField(field: Field, withKind = true): HTMLElement {
  const { id, value, set, around, schema } = field
  const { kind, ...plane } = inside(inside(value).open)
  const steps = items(inside(value).steps)
  // A file with a kind stands for the same choice as the file alone.
  const file = steps.length || !('file' in plane) ? value : { open: plane }
  const choices = around.images.filter(
    (image) => schema.type !== 'string' || typeof image.value === 'string',
  )
  const own = isValues(value) && !choices.some((image) => same(image.value, file))
  const select = choiceField(
    { ...field, value: own ? value : file },
    own ? [...choices, { value, label: 'A program' }] : choices,
  )
  if (schema.type === 'string') return select
  select.add(option('file', 'Another file…'))
  select.addEventListener('change', async () => {
    if (select.value !== 'file') return
    const added = await around.addFile()
    if (added !== undefined) set(added)
    else select.selectedIndex = choices.findIndex((image) => same(image.value, value))
  })
  if (withKind && !own && isValues(file)) {
    const read = choiceField(
      {
        id: `${id}-kind`,
        value: kind ?? '',
        set: (next) => set({ open: { ...plane, ...(next ? { kind: next } : {}) } }),
      },
      [
        { value: '', label: 'as the file says' },
        ...kinds.map((item) => ({ value: item, label: item })),
      ],
    )
    const label = h('label', { for: read.id }, 'Read it as')
    return h('div', { class: 'stack' }, select, h('div', { class: 'read-as' }, label, read))
  }
  if (!own) return select
  const text = jsonField({ id: `${id}-program`, value, set })
  text.setAttribute('aria-label', 'The program as JSON')
  return h('div', { class: 'stack' }, select, text)
}

/** Several named images. */
function imagesField({ id, value, set, around, schema }: Field): HTMLElement {
  const own = inside(value)
  const rows = Object.entries(own).map(([name, image]) => {
    const { [name]: _old, ...rest } = own
    const label = h('input', { value: name, 'aria-label': `Name of the image ${name}` })
    label.addEventListener('change', () => {
      if (label.value && !(label.value in rest)) set({ ...rest, [label.value]: image })
    })
    const field = { id: `${id}-${name}`, key: name, schema: inside(schema.additionalProperties) }
    const change: SetValue = (next) => set(next === undefined ? rest : { ...own, [name]: next })
    const choose = imageField({ ...field, value: image, set: change, around }, false)
    const remove = iconButton('close', `Remove ${name}`, () =>
      set(Object.keys(rest).length ? rest : undefined),
    )
    return h('div', { class: 'pair' }, label, choose, remove)
  })
  const add = h('button', { id, type: 'button' }, 'Add an image')
  add.addEventListener('click', () => {
    const name = ['a', 'b', 'c', 'd', 'e', 'f'].find((letter) => !(letter in own)) ?? 'other'
    set({ ...own, [name]: 'source' })
  })
  return h('div', { class: 'stack' }, ...rows, add)
}

/** One way to set a value: a number, one of a few words, or an object. */
interface Way {
  readonly label: string
  readonly schema: Values
  readonly start: Json
  fits(value: Json | undefined): boolean
}

function waysOf(schema: Values, key: string, around: Surroundings): readonly Way[] {
  return items(schema.anyOf).flatMap((item): readonly Way[] => {
    const one = inside(item)
    const allowed = items(one.enum)
    if (allowed.length)
      return allowed.map((word) => ({
        label: String(word),
        schema: {},
        start: word,
        fits: (value) => same(value, word),
      }))
    const start = startOf(one, key, around)
    return one.type === 'object'
      ? [
          {
            label: Object.keys(inside(one.properties)).join(', '),
            schema: one,
            start,
            fits: isValues,
          },
        ]
      : [{ label: 'a number', schema: one, start, fits: (value) => typeof value === 'number' }]
  })
}

function waysField(field: Field): HTMLElement {
  const { id, key, schema, value, set, around } = field
  const ways = waysOf(schema, key, around)
  const at = ways.findIndex((way) => way.fits(value))
  const chosen = ways[at]?.schema ?? {}
  const plain = !('type' in chosen)
  const select = h('select', {
    id: plain ? id : `${id}-way`,
    'aria-label': `How to set ${words(key)}`,
  })
  for (const [i, { label }] of ways.entries()) select.add(option(String(i), label, i === at))
  select.addEventListener('change', () => set(ways[Number(select.value)]?.start))
  if (plain) return select
  return h('div', { class: 'stack' }, select, fieldOf({ ...field, schema: chosen }))
}

const isSpan = (schema: Values) => Object.keys(inside(schema.properties)).join() === 'min,max'

/** A smallest and a largest value. Each can stay empty. */
function spanField({ id, value, set }: Field): HTMLElement {
  const own = inside(value)
  const ends = (['min', 'max'] as const).map((end) => {
    const box = h('input', {
      id: end === 'min' ? id : `${id}-max`,
      type: 'number',
      step: 'any',
      placeholder: end === 'min' ? 'any' : 'any',
      'aria-label': end === 'min' ? 'At least' : 'At most',
    })
    const now = own[end]
    if (typeof now === 'number') box.value = String(now)
    box.addEventListener('change', () => {
      const { [end]: _old, ...rest } = own
      const next = box.value === '' ? rest : { ...rest, [end]: box.valueAsNumber }
      if (Object.keys(next).length) set(next)
    })
    return box
  })
  return h('div', { class: 'span' }, ends[0], h('span', {}, 'to'), ends[1])
}

function objectField({ id, schema, value, set, around }: Field): HTMLElement {
  const own = inside(value)
  const group = h('div', { class: 'group' })
  for (const [key, item] of Object.entries(inside(schema.properties))) {
    const field = { id: `${id}-${key}`, key, schema: inside(item), value: own[key], around }
    group.append(
      h('label', { for: field.id }, words(key)),
      fieldOf({ ...field, set: (next, moving) => set({ ...own, [key]: next ?? null }, moving) }),
    )
  }
  return group
}

/** The control for one parameter. The element with `id` is the one that a label names. */
export function fieldOf(field: Field): HTMLElement {
  const { id, schema, value, set } = field
  if (isImage(schema) || schema.default === 'source') return imageField(field)
  if (schema.type === 'object' && isImage(inside(schema.additionalProperties)))
    return imagesField(field)
  if (schema.anyOf) return waysField(field)
  const allowed = items(schema.enum)
  if (allowed.length)
    return choiceField(
      field,
      allowed.map((item) => ({ value: item, label: String(item) })),
    )
  switch (schema.type) {
    case 'number':
    case 'integer':
      return numberField(field)
    case 'boolean':
      return choiceField(field, [
        { value: true, label: 'yes' },
        { value: false, label: 'no' },
      ])
    case 'color': {
      const box = h('input', { id, type: 'color', value: String(value ?? '#000000') })
      box.addEventListener('input', () => set(box.value, true))
      box.addEventListener('change', () => set(box.value))
      return box
    }
    case 'string': {
      const box = h('input', { id, type: 'text', spellcheck: 'false', value: String(value ?? '') })
      box.addEventListener('change', () => set(box.value))
      return box
    }
    case 'object':
      return isSpan(schema) ? spanField(field) : objectField(field)
    default:
      return jsonField(field)
  }
}

/** A value to begin with. The person changes it from there. */
export function startOf(schema: Values, key: string, around: Surroundings): Json {
  if (schema.default !== undefined) return schema.default
  if (isImage(schema)) return 'source'
  if (schema.type === 'object' && isImage(inside(schema.additionalProperties)))
    return { a: 'source' }
  // A rule that finds the number is a better start than a guess.
  const ways = waysOf(schema, key, around)
  const [first] = ways
  if (first) return (ways.find((way) => typeof way.start === 'string') ?? first).start
  const [word] = items(schema.enum)
  if (word !== undefined) return word
  switch (schema.type) {
    case 'number':
    case 'integer': {
      const { width = 64, height = 64, samples } = around
      const low = numberOf(schema.minimum) ?? numberOf(schema.exclusiveMinimum)
      const high = numberOf(schema.maximum)
      if (key === 'width') return Math.max(1, Math.round(width / 2))
      if (key === 'height') return Math.max(1, Math.round(height / 2))
      if (low === undefined && samples)
        return Number(((samples.low + samples.high) / 2).toPrecision(3))
      // Limits such as 0 to 64 are far apart, and small numbers are common.
      if (schema.exclusiveMinimum !== undefined && low !== undefined) return low + 1
      return low ?? high ?? 0
    }
    case 'boolean':
      return true
    case 'color':
      return '#ff8000'
    case 'object':
      return isSpan(schema)
        ? { min: 0 }
        : Object.fromEntries(
            Object.entries(inside(schema.properties)).map(([id, item]) => [
              id,
              startOf(inside(item), id, around),
            ]),
          )
    default:
      return ''
  }
}
