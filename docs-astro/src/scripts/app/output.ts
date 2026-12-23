// The output panel: format, size, limits, and what the new file no longer holds.
import { button, h } from './dom.ts'
import { type Field, fieldOf, inside, type Surroundings } from './fields.ts'
import { bytes, size } from './numbers.ts'
import type { Json, Pixel, Values } from './program.ts'
import { endingOf } from './program.ts'
import type { Converted, Show } from './protocol.ts'

/** What the page writes when the person has changed nothing. */
export const firstRecipe: Values = { format: 'webp' }

export const letItChoose = ['webp', 'png', 'jpeg']

export interface OutputState {
  readonly recipe: Values
  /** Bytes of the opened file. */
  readonly before?: number
  /** Upright size of the opened picture. */
  readonly source?: { readonly width: number; readonly height: number }
  /** The steps change the picture, so the recipe has no part of its own. */
  readonly steps: boolean
  readonly values: boolean
  readonly converted?: Converted
  readonly problem?: string
  readonly suggested?: Values
  readonly busy: boolean
  readonly shown: boolean
  readonly name: string
  /** Outputs that the program itself names. */
  readonly outputs: readonly string[]
}

export interface OutputEvents {
  change(recipe: Values, moving: boolean): void
  showResult(on: boolean): void
  suggest(recipe: Values): void
  drawRegion(): void
  results(): void
}

type Sides = { readonly width: number; readonly height: number }

/** The part of a picture that fills a shape, around a focal point in percent. */
export function regionAround({ width, height }: Sides, target: Sides, { x, y }: Pixel) {
  const scale = Math.min(width / target.width, height / target.height)
  const wide = Math.min(width, Math.max(1, Math.round(target.width * scale)))
  const high = Math.min(height, Math.max(1, Math.round(target.height * scale)))
  const place = (percent: number, whole: number, part: number) =>
    Math.round(Math.min(whole - part, Math.max(0, (whole * percent) / 100 - part / 2)))
  return { x: place(x, width, wide), y: place(y, height, high), width: wide, height: high }
}

/** The focal point of a part, in percent. It is the middle when there is no part. */
export function focusOf({ width, height }: Sides, region: Json | undefined) {
  const part = inside(region)
  const share = (at: Json | undefined, length: Json | undefined, whole: number) =>
    typeof at === 'number' && typeof length === 'number'
      ? Math.round((100 * (at + length / 2)) / whole)
      : 50
  return { x: share(part.x, part.width, width), y: share(part.y, part.height, height) }
}

const formats = [
  ['webp', 'WebP'],
  ['jpeg', 'JPEG'],
  ['png', 'PNG'],
  ['avif', 'AVIF'],
  ['gif', 'GIF'],
  ['tiff', 'TIFF, keeps values'],
  ['cog', 'COG, keeps values'],
  ['npy', 'NPY, keeps values'],
  ['ome-tiff', 'OME-TIFF'],
  ['ome-zarr', 'OME-Zarr (ZIP)'],
] as const
const pictures = ['webp', 'jpeg', 'png', 'avif', 'gif']
export const keepsValues = (format: Json | undefined) =>
  formats.some(([id]) => id === format && !pictures.includes(id))
const withQuality = ['webp', 'jpeg', 'avif']
const defaults: Readonly<Record<string, number>> = { webp: 80, jpeg: 80, avif: 72 }

const around: Surroundings = { images: [], columns: [], addFile: async () => undefined }

/** The name of the new file. */
export function outputName(name: string, blob: Blob, format: Json | undefined) {
  const type = /\/(?:x-)?([a-z]+)/u.exec(blob.type)?.[1]
  const ending = endingOf(typeof format === 'string' ? format : type)
  const base = name.replace(/^.*\//u, '').replace(/\.[^.]+$/u, '') || 'picture'
  return `${base}-new.${ending}`
}

/** What the new file no longer holds. `convert` tells what it left out, and not that it compressed. */
export function lossesOf(
  { width, height, unchanged, changes, recipe }: Omit<Converted, 'blob'>,
  { source, steps }: Pick<OutputState, 'source' | 'steps'>,
): readonly string[] {
  if (unchanged) return ['The file already fits. You get the same bytes.']
  const { quality, region } = recipe
  const smaller = !steps && !region && source && width * height < source.width * source.height
  const lines = [
    ...(smaller
      ? [`${size(source.width, source.height)} pixels became ${size(width, height)}.`]
      : []),
    ...(typeof quality === 'number'
      ? [`Compressed with quality ${quality}. Pixels change a little.`]
      : []),
    ...changes.map(({ message }) => message),
  ]
  return lines.length ? lines : ['Nothing is lost.']
}

export function createOutput(panel: HTMLElement, events: OutputEvents) {
  const form = h('div', { class: 'controls' })
  const told = h('div', { class: 'outcome' })
  panel.replaceChildren(form, told)
  let link: string | undefined
  let shape = ''
  // A box with text that the browser has not reported as a change yet. The form is not built again
  // while a hand types in it, because the text would be lost.
  let typed: Element | undefined
  let waiting: OutputState | undefined
  form.addEventListener(
    'input',
    ({ target }) => {
      if (target instanceof HTMLInputElement) typed = target
    },
    true,
  )
  // Every change leads to a new call of render(). A script can use another control without leaving
  // the box, so take its text first.
  form.addEventListener(
    'change',
    ({ target }) => {
      waiting = undefined
      const box = typed
      typed = undefined
      if (box && box !== target) box.dispatchEvent(new Event('change'))
    },
    true,
  )
  // The text can be the same as before. Then there is no change. Let a click on the form end first.
  form.addEventListener('focusout', () => {
    typed = undefined
    setTimeout(() => waiting && render(waiting), 300)
  })

  function renderForm(state: OutputState) {
    const { recipe, source, steps, values } = state
    let now = recipe
    const put = (changes: Values, moving = false) => {
      const kept = Object.entries({ ...now, ...changes }).filter(([, value]) => value !== null)
      now = Object.fromEntries(kept)
      const { width, height, region } = now
      const sized = 'width' in changes || 'height' in changes
      if (sized && now.fit === 'cover' && region && source && width && height)
        now = {
          ...now,
          region: regionAround(
            source,
            { width: Number(width), height: Number(height) },
            focusOf(source, region),
          ),
        }
      events.change(now, moving)
    }
    const field = (
      key: string,
      label: string,
      schema: Values,
      value: Json | undefined,
      set: Field['set'],
      hint = '',
    ) => {
      const id = `output-${key}`
      const control = fieldOf({ id, key, schema, value, set, around: { ...around, ...source } })
      return h(
        'div',
        { class: 'field' },
        h('div', { class: 'field-head' }, h('label', { for: id }, label)),
        control,
        hint && h('p', { class: 'hint' }, hint),
      )
    }
    /** A whole number that can stay empty. */
    const optional = (key: string, label: string, placeholder: string, factor = 1) => {
      const value = now[key]
      const box = h('input', {
        id: `output-${key}`,
        type: 'number',
        min: 1,
        step: factor === 1 ? 1 : 'any',
        placeholder,
        value: typeof value === 'number' ? value / factor : undefined,
      })
      box.addEventListener('change', () => {
        if (box.reportValidity())
          put({
            [key]: box.value === '' ? null : Math.max(1, Math.round(box.valueAsNumber * factor)),
          })
      })
      return h('div', {}, h('label', { for: box.id }, label), box)
    }

    const { format, fit = 'inside', width, height } = now
    const accepts = now.accept !== undefined
    const select = h('select', { id: 'output-format' })
    select.add(new Option('Let it choose', 'accept', accepts, accepts))
    for (const [id, name] of formats)
      if (values || pictures.includes(id) || id === format)
        select.add(new Option(name, id, id === format, id === format))
    select.addEventListener('change', () => {
      const chosen = select.value
      const {
        quality: _quality,
        lossless: _lossless,
        accept: _accept,
        format: _format,
        ...rest
      } = now
      const {
        maxBytes: _max,
        maxBase64Bytes: _base64,
        background: _background,
        range: _range,
        palette: _palette,
        ...plain
      } = rest
      const kept = chosen === 'accept' || pictures.includes(chosen) ? rest : plain
      now = kept
      put(chosen === 'accept' ? { accept: letItChoose } : { format: chosen })
    })
    const parts: (HTMLElement | false)[] = [
      h(
        'div',
        { class: 'field' },
        h('div', { class: 'field-head' }, h('label', { for: select.id }, 'Format')),
        select,
        accepts &&
          h(
            'p',
            { class: 'hint' },
            'WebP, PNG or JPEG, whichever suits the picture. A file that already fits stays as it is.',
          ),
      ),
      h(
        'div',
        { class: 'field' },
        h('div', { class: 'field-head' }, h('span', {}, 'Largest size')),
        h(
          'div',
          { class: 'pair' },
          optional('width', 'Width', 'any'),
          optional('height', 'Height', 'any'),
        ),
        h('p', { class: 'hint' }, 'In pixels. Nothing is enlarged.'),
      ),
    ]
    if (width !== undefined && height !== undefined) {
      parts.push(
        field(
          'fit',
          'Fit',
          { type: 'string', enum: ['inside', 'cover', 'contain', 'fill'] },
          fit,
          (next) =>
            put({
              fit: next === 'inside' || next === undefined ? null : next,
              ...(next === 'cover' ? {} : { region: null }),
            }),
          {
            inside: 'Keeps the whole picture and its shape.',
            cover: 'Fills the size and cuts what is left over.',
            contain: 'Keeps the whole picture and adds a border.',
            fill: 'Stretches the picture.',
          }[String(fit)],
        ),
      )
      if (
        fit === 'cover' &&
        source &&
        !steps &&
        typeof width === 'number' &&
        typeof height === 'number'
      ) {
        const focus = { ...focusOf(source, now.region) }
        const percent = { type: 'integer', minimum: 0, maximum: 100 }
        const target = { width, height }
        const move =
          (axis: 'x' | 'y'): Field['set'] =>
          (next, moving) => {
            if (typeof next !== 'number') return
            focus[axis] = next
            put({ region: regionAround(source, target, focus) }, moving)
          }
        parts.push(
          field('focus-x', 'Keep, from the left %', percent, focus.x, move('x')),
          field('focus-y', 'Keep, from the top %', percent, focus.y, move('y')),
        )
      }
    }
    if (typeof format === 'string' && withQuality.includes(format) && now.lossless !== true)
      parts.push(
        field(
          'quality',
          'Quality',
          { type: 'integer', minimum: 1, maximum: 100 },
          now.quality ?? defaults[format],
          (next, moving) => put({ quality: next ?? null }, moving),
        ),
      )
    if (accepts || format === 'webp' || format === 'avif') {
      const box = h('input', { type: 'checkbox', id: 'output-lossless' })
      box.checked = now.lossless === true
      box.addEventListener('change', () =>
        put(box.checked ? { lossless: true, quality: null } : { lossless: null }),
      )
      parts.push(h('label', { class: 'check' }, box, 'Keep every pixel exactly'))
    }
    if (accepts || (typeof format === 'string' && pictures.includes(format)))
      parts.push(
        h(
          'div',
          { class: 'field' },
          h('div', { class: 'field-head' }, h('span', {}, 'Largest file')),
          h(
            'div',
            { class: 'pair' },
            optional('maxBytes', 'File, KB', 'any', 1000),
            optional('maxBase64Bytes', 'As Base64, KB', 'any', 1000),
          ),
          h('p', { class: 'hint' }, 'Quality goes down first, and then the size of the picture.'),
        ),
        field(
          'background',
          'Color behind transparent parts',
          { type: 'color' },
          now.background ?? '#ffffff',
          (next, moving) => put({ background: next ?? null }, moving),
        ),
      )
    if (!steps && source) {
      const region = inside(now.region)
      const has = typeof region.width === 'number'
      parts.push(
        h(
          'div',
          { class: 'field' },
          h('div', { class: 'field-head' }, h('span', {}, 'Part of the picture')),
          has && h('p', {}, `${region.width} × ${region.height} at ${region.x}, ${region.y}`),
          h(
            'div',
            { class: 'row' },
            button(has ? 'Draw another part' : 'Draw a part to keep', events.drawRegion),
            has && button('Use all of it', () => put({ region: null })),
          ),
        ),
      )
    }
    form.replaceChildren(...parts.filter((part) => part instanceof HTMLElement))
  }

  function clear() {
    if (link) URL.revokeObjectURL(link)
    link = undefined
    told.replaceChildren()
  }

  function renderOutcome(state: OutputState) {
    const { converted, problem, suggested, busy, before, shown, name, outputs } = state
    clear()
    const parts: (HTMLElement | false | undefined)[] = []
    const losses: HTMLElement[] = []
    if (problem)
      parts.push(
        h(
          'div',
          { class: 'problem', role: 'alert' },
          h('p', {}, problem),
          suggested && button('Use the suggestion', () => events.suggest(suggested)),
        ),
      )
    if (converted) {
      const { blob, width, height, unchanged } = converted
      link = URL.createObjectURL(blob)
      const share = before ? Math.round(100 * (blob.size / before - 1)) : undefined
      const save = h(
        'a',
        {
          id: 'download',
          class: 'primary button',
          href: link,
          download: outputName(name, blob, converted.recipe.format),
        },
        'Download',
      )
      const box = h('input', { type: 'checkbox', id: 'show-result' })
      box.checked = shown
      box.addEventListener('change', () => events.showResult(box.checked))
      parts.push(
        h(
          'p',
          { class: 'new-size' },
          h('strong', { id: 'output-bytes', title: `${blob.size} bytes` }, bytes(blob.size)),
          h(
            'span',
            { id: 'output-size' },
            `${keepsValues(converted.recipe.format) ? String(converted.recipe.format).toUpperCase() : blob.type.replace('image/', '').toUpperCase()}, ${size(width, height)}`,
          ),
          share !== undefined &&
            h(
              'span',
              { class: share < 0 ? 'less' : 'extra' },
              `${share > 0 ? '+' : share < 0 ? '−' : ''}${Math.abs(share)}%`,
            ),
        ),
        h(
          'div',
          { class: 'row' },
          save,
          !keepsValues(converted.recipe.format) &&
            h('label', { class: 'check' }, box, 'Show it in the picture'),
        ),
      )
      losses.push(
        h('h3', {}, unchanged ? 'Nothing was changed' : 'What changes in the new file'),
        h('ul', { id: 'changes' }, ...lossesOf(converted, state).map((text) => h('li', {}, text))),
      )
    } else if (!problem)
      parts.push(
        h('p', { class: 'hint' }, busy ? 'Making the new file…' : 'Open a file to convert it.'),
      )
    if (outputs.length)
      parts.push(
        h('h3', {}, 'Outputs of the program'),
        h('p', { class: 'hint' }, outputs.join(', ')),
        button('Make and download them', events.results),
      )
    told.toggleAttribute('data-busy', busy)
    told.replaceChildren(
      h('div', { class: 'made' }, ...parts.filter((part) => part instanceof HTMLElement)),
      h('div', { class: 'losses' }, ...losses),
    )
  }

  function render(state: OutputState) {
    const { recipe, source, steps, values } = state
    // Only rebuild the form when it needs other controls. A hand may be on one of them.
    const { width, height, format, fit, region, lossless, accept } = recipe
    const next = JSON.stringify([
      !!width,
      !!height,
      format,
      fit,
      !!accept,
      lossless,
      source,
      steps,
      values,
      fit === 'cover' ? 0 : region,
    ])
    const active = document.activeElement
    waiting = next !== shape && typed && typed === active ? state : undefined
    if (next !== shape && !waiting) {
      shape = next
      renderForm(state)
      if (active?.id) document.getElementById(active.id)?.focus({ preventScroll: true })
    }
    renderOutcome(state)
  }

  return {
    clear,
    render,
    /** Build the form again, after the recipe came from somewhere else. */
    reset() {
      shape = ''
      typed = undefined
    },
  }
}

/** The display settings that fit into a recipe. */
export const showIn = ({ palette, range }: Show): Values => ({
  ...(palette && palette !== 'grayscale' ? { palette } : {}),
  ...(range ? { range } : {}),
})
