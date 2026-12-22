import type {
  NormalizedScientificDatasetDescriptor as Descriptor,
  ScientificAxisDescriptor,
} from '../scientific/dataset.ts'
import { axisKey } from './describe.ts'
import { xyAxes } from './describe-dataset.ts'

/** An image inside a dataset: two axes, and one index for each other axis. */
export interface Plane {
  readonly dataset: number
  readonly axes: readonly [string, string]
  readonly size: readonly [number, number]
  readonly at: Readonly<Record<string, number>>
  readonly score: number
}

/** An axis under the name that `inspect` shows. */
export interface Axis {
  readonly key: string
  readonly axis: ScientificAxisDescriptor
}

export const isChannel = ({ axis }: Axis) => axis.kind === 'channel' || axis.kind === 'spectral'
export const isFrame = ({ axis }: Axis) => axis.id === 'page' || axis.id === 'frame'
export const axesOf = ({ axes }: Descriptor) =>
  axes.map((axis, i): Axis => ({ key: axisKey(axis, i), axis }))

/** Positions that were chosen already, by the name of their axis. */
export type Fixed = Readonly<Record<string, unknown>>

/** At most one image: no more than two axes are left with several positions. */
export const isFlat = (axes: readonly Axis[], fixed: Fixed = {}) =>
  axes.filter(({ key, axis }) => axis.length > 1 && !Object.hasOwn(fixed, key)).length < 3

/** Dimensions of an array whose file does not say what they are. */
const isUnnamed = ({ axis }: Axis) => /^(?:axis|dim)\d+$/u.test(axis.id)
const isMatlab = ([first, second]: readonly Axis[]) =>
  first?.axis.id === 'row' && second?.axis.id === 'column'

/** The dimensions in the order of an index such as `a[i, j, k]`. */
function dimensionsOf({ capabilities: { planeReads } }: Descriptor, axes: readonly Axis[]) {
  if (planeReads.kind !== 'ordered-axis-pairs') return axes
  // The first pair is the last dimension and the one before it.
  const ids = [...new Set([...planeReads.pairs.flat(), ...axes.map(({ axis }) => axis.id)])]
  return ids.reverse().flatMap((id) => axes.find(({ axis }) => axis.id === id) ?? [])
}

/** Dimensions from the one that runs across to the slowest one. */
function drawnOrder(descriptor: Descriptor, axes: readonly Axis[]) {
  // The first dimension of a volume of voxels is x. MATLAB counts row, column and then the pages.
  if (/(?:^|-)x$/iu.test(axes[0]?.axis.id ?? '')) return axes
  const dimensions = dimensionsOf(descriptor, axes)
  const [rows, columns, ...pages] = dimensions
  if (rows && columns && isMatlab(axes)) return [columns, rows, ...pages]
  return [...dimensions].reverse()
}

/**
 * Colors, a few channels, or steps of time beside a picture. Nobody wants to see such an axis as the
 * width or the height.
 */
function isShort({ axis: { id, kind, length } }: Axis, axes: readonly Axis[]) {
  if (kind === 'time' || /^time$/iu.test(id))
    return axes.filter(({ axis }) => axis.id !== id && axis.length > 4).length > 1
  if (kind !== 'index' && kind !== 'other') return false
  const least = length === 1 ? 1 : 4
  return length <= least && axes.filter(({ axis }) => axis.length > least).length > 1
}

/** The dimension of an array that probably holds red, green and blue, and perhaps opacity. */
export function colorAxis(
  descriptor: Descriptor,
  axes: readonly Axis[],
  { axes: shown }: Plane,
): Axis | undefined {
  const { components, sampleType } = descriptor
  if (components.length > 1 || !/^(?:uint(?:8|16)|float\d+)$/u.test(sampleType)) return
  if (!axes.every(isUnnamed) && !isMatlab(axes)) return
  const dimensions = dimensionsOf(descriptor, axes)
  const [first] = dimensions
  const last = dimensions.at(-1)
  const free = (item: Axis | undefined) => item && !shown.includes(item.key)
  if (
    free(last) &&
    (last?.axis.length === 3 || (last?.axis.length === 4 && sampleType === 'uint8'))
  )
    return last
  // Three slices of a volume are not colors, but three planes of bytes are.
  return free(first) && first?.axis.length === 3 && sampleType === 'uint8' ? first : undefined
}

/** How likely it is that two axes show what a person wants to see. */
function pairScore(across: ScientificAxisDescriptor, down: ScientificAxisDescriptor) {
  const both = (...kinds: string[]) => kinds.includes(across.kind) && across.kind === down.kind
  if (across.id.toLowerCase() === 'x' && down.id.toLowerCase() === 'y') return 5
  if (both('space')) return 4
  if (both('reciprocal-space', 'angle', 'index')) return 3
  return across.kind === 'spectral' || down.kind === 'spectral' ? 1 : 2
}

/**
 * Images of a dataset, best first. Only the X/Y plane when there is one. `all` gives every pair of
 * axes that the reader can show.
 */
export function planesOf(
  descriptor: Descriptor,
  axes: readonly Axis[],
  dataset: number,
  all: boolean,
  fixed: Fixed = {},
) {
  const { planeReads } = descriptor.capabilities
  const usual = xyAxes(descriptor)
  const order = drawnOrder(descriptor, axes)
  const short = axes.filter((item) => isShort(item, axes)).map(({ axis }) => axis.id)
  const isGood = (pair: readonly [string, string]) => !pair.some((id) => short.includes(id))
  const isFree = (pair: readonly [string, string]) =>
    !axes.some(({ key, axis }) => pair.includes(axis.id) && Object.hasOwn(fixed, key))
  const usable = (every: readonly (readonly [string, string])[]) => {
    const free = all ? every : every.filter(isFree)
    // A wrong axis in the choice gets a message of its own.
    return free.length ? free : every
  }
  const pairs: (readonly [string, string])[] = []
  if (usual && !all) pairs.push(usual)
  else if (planeReads.kind === 'ordered-axis-pairs') {
    // Without axis names, the first pair is the one that the reader takes for the picture.
    const one = !all && axes.every(({ axis }) => axis.kind === 'index')
    const free = usable(planeReads.pairs)
    const first = free.find(isGood) ?? free[0]
    pairs.push(...(one && first ? [first] : free))
  } else if (planeReads.kind === 'any-axis-pair')
    pairs.push(
      ...usable(
        axes.flatMap(({ axis: a }) => axes.map(({ axis: b }): [string, string] => [a.id, b.id])),
      ),
    )
  const planes: Plane[] = []
  for (const [across, down] of pairs) {
    const a = axes.findIndex(({ axis }) => axis.id === across)
    const b = axes.findIndex(({ axis }) => axis.id === down)
    const x = axes[a]
    const y = axes[b]
    if (!x || !y || a === b) continue
    const others = axes.filter((item) => item !== x && item !== y && item.axis.length > 1)
    const { length: width } = x.axis
    const { length: height } = y.axis
    // One line of values has no picture, unless the recipe names both axes.
    if (!all && width === 1 && height === 1 && others.length) continue
    // Rows by columns, as the program that wrote the array prints it.
    const [column, row] = [order.indexOf(x), order.indexOf(y)]
    const stored = (column === 0 ? 0.6 : 0) + (row === 1 ? 0.3 : 0) + (column < row ? 0.4 : 0)
    planes.push({
      dataset,
      axes: [x.key, y.key],
      size: [width, height],
      at: Object.fromEntries(
        others.map((item) => [
          item.key,
          isChannel(item) || isFrame(item) ? 0 : item.axis.length >> 1,
        ]),
      ),
      score:
        Math.log2(width * height) +
        2 * pairScore(x.axis, y.axis) +
        (planeReads.kind === 'any-axis-pair' ? stored : 0) -
        (isGood([across, down]) ? 0 : 100),
    })
  }
  return planes.sort((a, b) => b.score - a.score)
}

/** The two axes of an array that holds one picture, when the file does not say which they are. */
export function flatAxes(
  descriptor: Descriptor,
  fixed: Fixed = {},
): readonly [string, string] | undefined {
  const axes = axesOf(descriptor)
  if (!isFlat(axes, fixed)) return
  return planesOf(descriptor, axes, 0, false, fixed)[0]?.axes
}
