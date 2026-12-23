import type { ScientificAxisDescriptor } from '../scientific/dataset.ts'

/** The axes of an OME file besides y and x. */
export type OmeName = 't' | 'c' | 'z'
export const omeNames: Readonly<Record<OmeName, string>> = {
  t: 'time',
  c: 'channel',
  z: 'depth',
}

interface Named {
  /** The name of the axis in `at`. */
  readonly key: string
  readonly axis: ScientificAxisDescriptor
}

// Names that only count: the pages of a TIFF, the axes of an array.
const onlyCounts = /^(?:page|frame|index|(?:axis|dim)[-_]?\d*)$/iu

/**
 * Give each axis its name in an OME file. `also` says that the file calls it something else. An axis
 * that finds no place is left over, so one of its positions must be chosen.
 */
export function omeAxes<T extends Named>(axes: readonly T[]) {
  const names = new Map<OmeName, T & { readonly name: OmeName; readonly also: boolean }>()
  const rest: T[] = []
  const place = (item: T, wanted: readonly OmeName[], also: boolean) => {
    const name = wanted.find((name) => !names.has(name))
    if (name) names.set(name, { ...item, name, also })
    else rest.push(item)
  }
  const counts = ({ axis }: T) =>
    (axis.kind === 'index' || axis.kind === 'other') && onlyCounts.test(axis.id)
  for (const item of axes) {
    const { id, kind } = item.axis
    if (kind === 'time') place(item, ['t'], false)
    else if (kind === 'channel') place(item, ['c'], false)
    else if (kind === 'spectral') place(item, ['c'], !/^c(?:hannel)?$/iu.test(id))
    else if (kind === 'space') place(item, ['z'], !/^(?:z|depth)$/iu.test(id))
    else if (!counts(item)) rest.push(item)
  }
  for (const item of axes) if (counts(item)) place(item, ['t', 'z', 'c'], true)
  return { named: [...names.values()], rest }
}
