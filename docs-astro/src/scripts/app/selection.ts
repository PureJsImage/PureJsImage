// What to read from the file: the image, the plane and the frame.
import type { InspectedAxis, InspectedDataset } from 'purejsimage/inspect'
import { h, option } from './dom.ts'
import { fieldOf, inside, type Surroundings } from './fields.ts'
import { shown, unitFor } from './numbers.ts'
import type { Json, Values } from './program.ts'
import type { Opened } from './protocol.ts'

const nothing: Surroundings = {
  images: [],
  columns: [],
  addFile: async () => undefined,
}

const isAxis = (id: string) => (axis: InspectedAxis) => axis.id.toLowerCase() === id

/** The axes that run across and down. */
export function shownAxes({ axes, plane }: InspectedDataset, open: Values): readonly string[] {
  if (Array.isArray(open.axes)) return open.axes.map(String)
  if (plane) return plane
  const known = ['x', 'y'].map((id) => axes.find(isAxis(id))?.id)
  return known.flatMap((id) => id ?? [])
}

function placeOn({ coordinates, unit }: InspectedAxis, index: number) {
  if (coordinates.type !== 'linear' || !unit) return ''
  const value = coordinates.origin + coordinates.step * index
  return shown(value, unitFor(unit, Math.abs(value)))
}

const names: Readonly<Record<string, string>> = {
  z: 'Z plane',
  c: 'Channel',
  channel: 'Channel',
  t: 'Time',
  frame: 'Frame',
}

/** `change` gets the new selection. */
export function selectionOf(
  { inspection: { datasets, datasetCount, image }, choices }: Opened,
  dataset: InspectedDataset | undefined,
  open: Values,
  change: (open: Values, moving: boolean) => void,
  openDataset: (index: number) => void,
): HTMLElement {
  const box = h('div', { class: 'step-body' })
  const add = (id: string, label: string, control: HTMLElement, hint = '') =>
    box.append(
      h(
        'div',
        { class: 'field' },
        h('div', { class: 'field-head' }, h('label', { for: id }, label)),
        control,
        hint && h('p', { class: 'hint' }, hint),
      ),
    )
  const slider = (
    key: string,
    length: number,
    value: Json | undefined,
    set: (at: number) => Values,
  ) =>
    fieldOf({
      id: `open-${key}`,
      key,
      schema: { type: 'integer', minimum: 0, maximum: Math.max(0, length - 1) },
      value: value ?? 0,
      set: (next, moving) => typeof next === 'number' && change(set(next), moving ?? false),
      around: nothing,
    })

  if (datasetCount > 1) {
    const now = typeof open.dataset === 'number' ? open.dataset : dataset?.index
    if (choices?.length || datasets.length === datasetCount) {
      const select = h('select', { id: 'open-dataset' })
      const items = choices?.length
        ? choices.map(({ dataset, name, size, unit }) => ({
            index: dataset,
            name,
            size: size?.join(' × '),
            unit,
          }))
        : datasets.map((item) => ({
            index: item.index,
            name: item.id ?? item.role,
            size: item.axes.map(({ id, length }) => `${id} ${length}`).join(' × '),
            unit: item.components?.[0]?.conversion?.unit ?? item.components?.[0]?.unit,
          }))
      for (const { index, name, size, unit } of items) {
        const label = [String(index), name, size, unit].filter(Boolean).join(' · ')
        select.add(option(String(index), label, index === now))
      }
      if (now === undefined) select.selectedIndex = -1
      select.addEventListener('change', () => openDataset(Number(select.value)))
      add('open-dataset', 'Dataset', select, `${datasetCount} datasets in this file.`)
    } else {
      const number = h('input', {
        id: 'open-dataset',
        type: 'number',
        min: 0,
        max: datasetCount - 1,
        value: now,
        required: true,
      })
      number.addEventListener('change', () => {
        if (number.reportValidity()) openDataset(number.valueAsNumber)
      })
      add('open-dataset', 'Dataset', number, `Use 0 to ${datasetCount - 1}.`)
    }
  }
  if (!dataset) return box

  const conversion = dataset.components?.[0]?.conversion
  if (conversion) {
    const select = h('select', { id: 'open-stored' })
    select.add(
      option(
        'values',
        conversion.unit ? `Values in ${conversion.unit}` : 'Measured values',
        open.stored !== true,
      ),
    )
    select.add(option('stored', 'Stored numbers', open.stored === true))
    select.addEventListener('change', () => {
      const { stored: _stored, ...rest } = open
      change(select.value === 'stored' ? { ...rest, stored: true } : rest, false)
    })
    const { scale, offset } = conversion
    add(
      select.id,
      'Use',
      select,
      `Value = stored number × ${scale} ${offset < 0 ? '−' : '+'} ${Math.abs(offset)}.`,
    )
  }

  const shown = shownAxes(dataset, open)
  const known = ['x', 'y'].every((id) => dataset.axes.some(isAxis(id)))
  if (!image && dataset.axes.length > 1 && (!known || open.axes !== undefined))
    for (const [i, label] of ['Across', 'Down'].entries()) {
      const select = h('select', { id: `open-axis-${i}` })
      for (const { id, length } of dataset.axes)
        select.add(option(id, `${id} (${length})`, id === shown[i]))
      select.addEventListener('change', () => {
        const next = [...shown]
        const other = next.indexOf(select.value)
        if (other >= 0) next[other] = shown[i] ?? ''
        next[i] = select.value
        const { at, ...rest } = open
        const left = dataset.axes.filter(({ id, length }) => length > 1 && !next.includes(id))
        const places = left.map(({ id }) => [id, inside(at)[id] ?? 0])
        const plane = places.length ? { at: Object.fromEntries(places) } : {}
        change({ ...rest, axes: next, ...plane }, false)
      })
      add(select.id, label, select)
    }

  for (const axis of dataset.axes) {
    const { id, length } = axis
    if (length < 2 || shown.includes(id)) continue
    const at = inside(open.at)
    const own = at[id] !== undefined || open.channel === undefined || !/^c(?:hannel)?$/iu.test(id)
    const value = own ? at[id] : open.channel
    const set = (index: number): Values =>
      own ? { ...open, at: { ...at, [id]: index } } : { ...open, channel: index }
    const place = typeof value === 'number' ? placeOn(axis, value) : ''
    add(`open-${id}`, names[id.toLowerCase()] ?? id, slider(id, length, value, set), place)
  }
  const { frames = 1, levels } = dataset
  if (frames > 1 && !dataset.axes.some(({ id }) => id === 'frame'))
    add(
      'open-frame',
      'Frame',
      slider('frame', frames, open.frame, (frame) => ({ ...open, frame })),
    )
  if (levels && levels.length > 1) {
    const select = h('select', { id: 'open-level' })
    for (const { level, lengths } of levels) {
      const size = shown.map((id) => lengths[dataset.axes.findIndex((axis) => axis.id === id)])
      select.add(
        option(String(level), `${level} · ${size.join(' × ')}`, level === (open.level ?? 0)),
      )
    }
    select.addEventListener('change', () => {
      const { level: _old, ...rest } = open
      change(select.value === '0' ? rest : { ...rest, level: Number(select.value) }, false)
    })
    add(
      'open-level',
      'Resolution',
      select,
      'Regions, filter sizes and areas use full-resolution pixels. Counts and areas are estimates above level 0.',
    )
  }
  if (!box.childElementCount)
    box.append(h('p', { class: 'hint' }, 'This file holds one image. Add a step to work on it.'))
  return box
}
