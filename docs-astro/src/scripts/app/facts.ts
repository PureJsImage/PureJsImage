// Everything the page knows about the opened file.
import type { InspectedDataset, Inspection, PointResult } from 'purejsimage/inspect'
import { button, h } from './dom.ts'
import { bytes, count, short, size, unitFor } from './numbers.ts'
import type { Pixel } from './program.ts'
import type { Opened } from './protocol.ts'

export interface FactsEvents {
  /** Choose files that belong to this one. */
  addFiles(): void
  /** Open the sample again with the file that was missing. */
  complete(): void
  setPoints(points: readonly Pixel[]): void
  /** Move point `i`. */
  setPlace(i: number, axis: 'x' | 'y', value: number): void
  copy(text: string): Promise<boolean>
}

const issues: Readonly<Partial<Record<Inspection['status'], string>>> = {
  open: 'No plane to show',
  partial: 'Choose a dataset',
  ambiguous: 'More than one reader fits',
  'missing-companion': 'A file is missing',
  unsupported: 'No reader opens this file',
  recognized: 'The format is known, but not read',
  malformed: 'This file is damaged or incomplete',
  unreadable: 'The file could not be read',
  'limit-exceeded': 'The file is over a limit',
}

export function lineOf({ inspection, size: total }: Opened, dataset: InspectedDataset | undefined) {
  const { format, reader, image } = inspection
  const { width, height, sampleType, channels, frames } = dataset ?? {}
  return [
    format ?? reader?.id.replace(/^.*\//u, ''),
    width && height ? size(width, height) : '',
    image?.bitDepth ? `${image.bitDepth}-bit` : sampleType,
    channels && channels > 1 ? `${channels} channels` : '',
    frames && frames > 1 ? `${frames} frames` : '',
    bytes(total),
  ]
    .filter(Boolean)
    .join(' · ')
}

function fieldSize({ axes }: InspectedDataset) {
  const [x, y] = ['x', 'y'].map((id) => axes.find((axis) => axis.id.toLowerCase() === id))
  if (x?.coordinates.type !== 'linear' || y?.coordinates.type !== 'linear') return ''
  if (!x.unit || x.unit !== y.unit) return ''
  // A format that always states a scale says nothing about this file.
  if (
    [x, y].some(
      ({ calibration = [] }) => !calibration.length || calibration.includes('format-default'),
    )
  )
    return ''
  const sides = [x, y].map(({ coordinates, length }) =>
    coordinates.type === 'linear' ? Math.abs(coordinates.step * length) : 0,
  )
  const unit = unitFor(x.unit, Math.max(...sides))
  return `${sides.map((side) => short(side * unit.factor)).join(' × ')} ${unit.name}`
}

function factsOf(opened: Opened, dataset: InspectedDataset | undefined) {
  const { inspection, companions } = opened
  const { image, reader, format, datasetCount } = inspection
  const facts: [string, string | undefined][] = [
    ['Format', format ?? reader?.id],
    ['Reader', reader?.id],
    ['Files', companions.length ? [opened.name, ...companions].join(', ') : undefined],
    ['File size', `${bytes(opened.size)} (${count(opened.size)} bytes)`],
    ['Datasets', datasetCount > 1 ? count(datasetCount) : undefined],
    ['Size', dataset?.width && dataset.height ? size(dataset.width, dataset.height) : undefined],
    [
      'Shown at',
      image?.orientation && image.orientation > 4
        ? `${size(image.displayWidth, image.displayHeight)}, turned upright`
        : undefined,
    ],
    ['Samples', image?.bitDepth ? `${image.bitDepth} bits` : dataset?.sampleType],
    ['Channels', dataset?.channels ? count(dataset.channels) : undefined],
    ['Transparency', image ? (image.hasAlpha ? 'yes' : 'no') : undefined],
    ['Frames', dataset?.frames && dataset.frames > 1 ? count(dataset.frames) : undefined],
    [
      'Unit',
      dataset?.components?.map(({ unit, conversion }) => conversion?.unit ?? unit).find(Boolean),
    ],
    ['Covers', dataset && fieldSize(dataset)],
    [
      'Axes',
      image ? undefined : dataset?.axes.map(({ id, length }) => `${id} ${length}`).join(', '),
    ],
    [
      'Resolutions',
      dataset?.levels && dataset.levels.length > 1 ? count(dataset.levels.length) : undefined,
    ],
    [
      'Map system',
      dataset?.spatialReference &&
        [dataset.spatialReference.authority, dataset.spatialReference.code]
          .filter(Boolean)
          .join(':'),
    ],
    ['No data', dataset?.noData === undefined ? undefined : String(dataset.noData)],
  ]
  return facts.filter((fact): fact is [string, string] => !!fact[1])
}

const readingOf = ({ value, unit, valid }: PointResult) => {
  if (!valid) return 'no data'
  if (typeof value !== 'number') return `${value}${unit ? ` ${unit}` : ''}`
  const own = unitFor(unit, Math.abs(value))
  return `${short(value * own.factor, 7)}${own.name ? ` ${own.name}` : ''}`
}

function difference(points: readonly PointResult[]) {
  const [a, b] = points
  if (typeof a?.value !== 'number' || typeof b?.value !== 'number' || !a.valid || !b.valid)
    return ''
  const apart = a.value - b.value
  const unit = unitFor(a.unit, Math.max(Math.abs(a.value), Math.abs(b.value)))
  return `A − B = ${apart > 0 ? '+' : ''}${short(apart * unit.factor, 5)}${unit.name ? ` ${unit.name}` : ''}`
}

export interface FactsState {
  readonly opened: Opened
  readonly dataset?: InspectedDataset
  readonly points: readonly Pixel[]
  readonly readings: readonly PointResult[]
  /** A sentence about the origin and the licence of a sample. */
  readonly credit?: Credit
  /** The sample lacks a file that the site has. */
  readonly incomplete: boolean
  readonly local: boolean
}

/** Text, or a link as text and address. */
export type Credit = readonly (string | readonly [text: string, href: string])[]

const creditOf = (credit: Credit) =>
  h(
    'p',
    { class: 'credit' },
    ...credit.map((part) => (typeof part === 'string' ? part : h('a', { href: part[1] }, part[0]))),
  )

/**
 * Write new places and values into the rows that are there, so that the focus and a half typed
 * number stay. The answer is false when the number of rows is another one.
 */
export function updatePoints(
  panel: HTMLElement,
  points: readonly Pixel[],
  readings: readonly PointResult[],
) {
  const outputs = panel.querySelectorAll<HTMLOutputElement>('.point output')
  if (!points.length || outputs.length !== points.length) return false
  for (const [i, output] of outputs.entries()) {
    const reading = readings[i]
    output.textContent = reading ? readingOf(reading) : '…'
    output.title = reading ? String(reading.value) : ''
    for (const axis of ['x', 'y'] as const) {
      const box = panel.querySelector<HTMLInputElement>(`#point-${i}-${axis}`)
      if (box && box !== document.activeElement) box.value = String(points[i]?.[axis] ?? '')
    }
  }
  const apart = panel.querySelector('#difference')
  if (apart) apart.textContent = difference(readings)
  return true
}

export function renderFacts(panel: HTMLElement, state: FactsState, events: FactsEvents) {
  const { opened, dataset, points, readings, credit, incomplete, local } = state
  const { inspection } = opened
  const { status, message, operations } = { ...inspection, operations: dataset?.operations ?? [] }
  const parts: (HTMLElement | undefined | false)[] = []
  if (status !== 'open')
    parts.push(
      h(
        'div',
        { class: 'notice' },
        h('h3', {}, issues[status] ?? status),
        h('p', {}, message ?? 'Check the file and try again.'),
        incomplete && button('Add square.bin', events.complete, { class: 'primary' }),
        local && button('Add files that belong to it', events.addFiles),
      ),
    )
  const list = h('dl', { class: 'facts' })
  for (const [name, value] of factsOf(opened, dataset))
    list.append(h('dt', {}, name), h('dd', {}, value))
  parts.push(list)

  if (operations.includes('point') && dataset?.width && dataset.height) {
    const { width, height } = dataset
    const rows = points.map((point, i) => {
      const letter = 'AB'[i] ?? ''
      const place = (axis: 'x' | 'y', most: number) => {
        const box = h('input', {
          type: 'number',
          min: 0,
          max: most - 1,
          value: point[axis],
          required: true,
          id: `point-${i}-${axis}`,
          'aria-label': `${axis.toUpperCase()} of point ${letter}`,
        })
        box.addEventListener('change', () => {
          if (box.reportValidity()) events.setPlace(i, axis, box.valueAsNumber)
        })
        return box
      }
      const reading = readings[i]
      return h(
        'div',
        { class: 'point' },
        h('strong', {}, letter),
        place('x', width),
        place('y', height),
        h(
          'output',
          { id: `reading-${i}`, title: reading ? String(reading.value) : undefined },
          reading ? readingOf(reading) : '…',
        ),
      )
    })
    const middle = { x: Math.floor(width / 2), y: Math.floor(height / 2) }
    const quarter = { x: Math.floor(width / 4), y: Math.floor(height / 4) }
    parts.push(
      h(
        'div',
        { class: 'points' },
        h('h3', {}, 'Values at points'),
        ...rows,
        points.length > 1 &&
          h('p', { class: 'difference', id: 'difference' }, difference(readings)),
        h(
          'div',
          { class: 'row' },
          points.length < 2 &&
            button(points.length ? 'Add point B' : 'Read a value', () =>
              events.setPoints([...points, points.length ? quarter : middle]),
            ),
          points.length > 0 && button('Remove the points', () => events.setPoints([])),
        ),
        h(
          'p',
          { class: 'hint' },
          points.length
            ? 'Click the picture to move the nearest point. The values come from the file, not from the colors.'
            : 'Reads a value from the file at the chosen coordinates.',
        ),
      ),
    )
  }

  const json = JSON.stringify(inspection, null, 2)
  const told = h('span', { role: 'status', class: 'hint' })
  parts.push(
    h(
      'details',
      { class: 'json' },
      h('summary', {}, 'All facts as JSON'),
      h(
        'div',
        { class: 'row' },
        button('Copy JSON', async () => {
          told.textContent = (await events.copy(json)) ? 'Copied.' : 'Select the text and copy it.'
        }),
        told,
      ),
      h('pre', { tabindex: 0, id: 'inspection' }, json),
    ),
    local &&
      status === 'open' &&
      button('Add files that belong to it', events.addFiles, { class: 'quiet' }),
    credit ? creditOf(credit) : undefined,
  )
  const open = panel.querySelector('details')?.open
  panel.replaceChildren(...parts.filter((part) => part instanceof HTMLElement))
  const details = panel.querySelector('details')
  if (open && details) details.open = true
}
