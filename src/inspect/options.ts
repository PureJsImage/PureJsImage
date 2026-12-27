import { invalidInput } from '../errors.ts'
import { validNames } from '../input-keys.ts'
import type { PointOptions } from './native.ts'
import type { PreviewOptions } from './preview.ts'
import type { SelectionOptions } from './selection.ts'
import type { InspectionOptions } from './types.ts'

type Names<T> = Readonly<Record<keyof T, true>>

const file = { companions: true, limits: true, name: true, reader: true } as const
const inspect: Names<InspectionOptions> = { dataset: true, page: true, ...file, signal: true }
const place = {
  at: true,
  axes: true,
  channel: true,
  stored: true,
  component: true,
  kind: true,
  frame: true,
  level: true,
  tolerantDecoding: true,
  ...inspect,
} as const
const extract: Names<SelectionOptions> = { region: true, ...place }
const readPoint: Names<PointOptions> = { x: true, y: true, ...place }
const preview: Names<PreviewOptions> = {
  width: true,
  height: true,
  format: true,
  quality: true,
  palette: true,
  range: true,
  contactSheet: true,
  ...extract,
}
const calls = { inspect: place, openInspection: inspect, extract, readPoint, preview }

/** An option that is ignored gives a wrong answer without a message, or a loop that never ends. */
export function checkOptions(call: keyof typeof calls, options: object, session = false) {
  if ('stored' in options && options.stored !== undefined && typeof options.stored !== 'boolean')
    throw invalidInput('Set "stored" to true or false.')
  if ('kind' in options && options.kind !== undefined) {
    const { kind } = options
    if (kind === 'mask' || kind === 'labels')
      throw invalidInput(
        `Set "kind" to "${kind}" in openImage or openView. This call does not use it.`,
      )
    if (kind !== 'color' && kind !== 'values') throw invalidInput('Set "kind" to color or values.')
  }
  const names = Object.keys(calls[call]).filter((name) => !(session && Object.hasOwn(file, name)))
  for (const key of Object.keys(options)) {
    if (names.includes(key)) continue
    let hint = ''
    if (session && Object.hasOwn(file, key)) hint = 'Give it to openInspection. '
    else if (/^(?:output|path|file)$/iu.test(key))
      hint =
        call === 'preview'
          ? 'preview returns the picture as "bytes". Save those bytes. '
          : call === 'extract'
            ? 'extract returns the file as "npy". Save those bytes. '
            : ''
    else if (/start|next|page|offset|from/iu.test(key))
      hint = 'For the next datasets, give "nextDataset" of the last answer as "dataset". '
    throw invalidInput(
      `Unknown ${call} option "${key.slice(0, 64)}". ${hint}Use ${validNames(key, names)}.`,
    )
  }
}
