import { type OmeName, omeAxes, omeNames } from '../../convert/ome-axes.ts'
import { change, listed } from '../../convert/report.ts'
import { invalidInput } from '../../errors.ts'
import type { Change } from '../../programs/types.ts'
import type { WrittenAxis } from '../../programs/writer.ts'
import type { ScientificAxisDescriptor } from '../../scientific/dataset.ts'
import { short } from '../shared/words.ts'
import type { Step } from '../step.ts'

const formatNames = { 'ome-tiff': 'OME-TIFF', 'ome-zarr': 'OME-Zarr' } as const

/** Names of channels, or the values of a spectral axis. Nothing when the file has none. */
function labelsOf({ entries = [], coordinates, length, unit }: ScientificAxisDescriptor) {
  const label = (i: number) => {
    if (entries[i]?.name) return entries[i].name
    if (coordinates.type === 'labels') return coordinates.values[i]
    const value =
      coordinates.type === 'lookup'
        ? coordinates.values[i]
        : coordinates.type === 'linear' && unit
          ? coordinates.origin + i * coordinates.step
          : undefined
    return value === undefined ? undefined : `${short(value)}${unit ? ` ${unit}` : ''}`
  }
  const labels = Array.from({ length }, (_, i) => label(i))
  return labels.some((text) => text) ? labels.map((text, i) => text || `Channel ${i}`) : undefined
}

/** Where the planes lie. Steps that differ by rounding only are one step. */
function positionsOf({ coordinates, unit, length }: ScientificAxisDescriptor) {
  if (coordinates.type === 'linear' && unit)
    return { start: coordinates.origin, step: coordinates.step, unit }
  if (coordinates.type !== 'lookup') return {}
  const { values } = coordinates
  const [start = 0] = values
  const step = length > 1 ? ((values.at(-1) ?? 0) - start) / (length - 1) : 0
  const even = values.every(
    (value, i) => Math.abs(value - start - i * step) < 1e-3 * Math.abs(step),
  )
  const own = unit ? { unit } : {}
  return even ? { start, ...(step ? { step } : {}), ...own } : { positions: values, ...own }
}

function writtenAxis(name: OmeName, axis: ScientificAxisDescriptor): WrittenAxis {
  const { length } = axis
  if (name !== 'c') return { name, length, ...positionsOf(axis) }
  const labels = labelsOf(axis)
  return { name, length, ...(labels ? { labels } : {}) }
}

/** The axes of a stack for an OME file, in the order of its planes, and what they leave out. */
export function stackOf(
  { planes, others = [] }: Step,
  format: keyof typeof formatNames,
): { readonly axes: readonly WrittenAxis[]; readonly changes: readonly Change[] } {
  const opened = planes?.axes ?? []
  const changes: Change[] = []
  const { named, rest } = omeAxes(
    opened.flatMap((key) => others.filter((other) => other.key === key)),
  )
  if (rest.length)
    throw invalidInput(
      `${formatNames[format]} has the axes time, channel and depth. Choose one position along ${listed(rest.map(({ key }) => `"${key}"`))} with "at".`,
    )
  const axes = opened.flatMap((key) => {
    const found = named.find((item) => item.key === key)
    if (!found) return []
    const { name, axis, also } = found
    if (also)
      changes.push(
        change(
          'METADATA_DROPPED',
          `The axis "${key}" is stored as ${omeNames[name]} (${name}). ${formatNames[format]} has no other axes.`,
        ),
      )
    return [writtenAxis(name, axis)]
  })
  // One chosen channel keeps its name.
  const [channel, ...more] = others.filter(
    ({ key, axis }) => axis.kind === 'channel' && !opened.includes(key),
  )
  if (channel && !more.length && !axes.some(({ name }) => name === 'c')) {
    const axis = writtenAxis('c', channel.axis)
    if (axis.labels) axes.push(axis)
  }
  const colors = others.some(
    ({ axis }) => axis.kind === 'channel' && axis.entries?.some(({ color }) => color !== undefined),
  )
  if (colors)
    changes.push(change('METADATA_DROPPED', 'The display colors of the channels were left out.'))
  const open = others.filter(({ unchosen }) => unchosen)
  if (open.length)
    changes.push(
      change(
        'PLANES_DROPPED',
        `The file has ${listed(open.map(({ key, unchosen }) => `${unchosen} positions along ${key}`))}. The output holds the first. Open the file with "at": { ${open.map(({ key }) => `"${key}": "all"`).join(', ')} } to keep all.`,
      ),
    )
  return { axes, changes }
}
