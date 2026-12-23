import { invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { choices, type PictureInput, splitPicture } from '../picture.ts'
import { recordValue, requiredString } from '../scientific/input-values.ts'
import type { Address, CopyReport } from './types.ts'

type Selection = Omit<Address, 'file'>
export type Question<T> = PictureInput<T, Selection>

function index(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw invalidInput('Choose a nonnegative integer for each picture index.')
  return value
}

// Check addresses from the index as well as from callers.
export function selection(value: unknown): Selection {
  const fields = recordValue(value, 'picture')
  checkKeys(fields, choices, 'picture field')
  const { page, dataset, frame, channel, at, axes, kind, stored, component } = fields
  if (page !== undefined && (index(page) < 1 || dataset !== undefined))
    throw invalidInput('Choose a positive page or a dataset.')
  if (kind !== undefined && kind !== 'color')
    throw invalidInput('Use kind "color" to display a picture.')
  if (stored !== undefined && typeof stored !== 'boolean')
    throw invalidInput('Set stored to true or false.')
  function pair(value: unknown): [string, string] {
    if (!Array.isArray(value) || value.length !== 2) throw invalidInput('Choose two axes.')
    return [requiredString(value[0], 'axis'), requiredString(value[1], 'axis')]
  }
  return {
    ...(page === undefined ? {} : { page: index(page) }),
    ...(dataset === undefined ? {} : { dataset: index(dataset) }),
    ...(frame === undefined ? {} : { frame: index(frame) }),
    ...(channel === undefined
      ? {}
      : { channel: typeof channel === 'string' ? channel : index(channel) }),
    ...(component === undefined ? {} : { component: index(component) }),
    ...(axes === undefined ? {} : { axes: pair(axes) }),
    ...(at === undefined
      ? {}
      : {
          at: Object.fromEntries(
            Object.entries(recordValue(at, 'at')).map(([k, v]) => [k, index(v)]),
          ),
        }),
    ...(stored === undefined ? {} : { stored }),
    ...(kind === undefined ? {} : { kind }),
  }
}
export function split<T>(item: Question<T>) {
  const { file, options } = splitPicture<T, Selection>(item, {})
  return { file, choice: selection(options) }
}

export function label({ file, ...choice }: Address) {
  const fields = Object.entries(choice)
  return fields.length
    ? `${file}#${fields.map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('&')}`
    : file
}

// The stored name identifies an entry. A place must carry a file the
// caller can open, even for an unnamed buffer or a browser File.
export function reopen<T>(report: CopyReport, resolve: (name: string) => T): CopyReport<T> {
  return {
    ...report,
    places: report.places.map((p) => ({
      ...p,
      picture: { ...p.picture, file: resolve(p.picture.file) },
    })),
  }
}
