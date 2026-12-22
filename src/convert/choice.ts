import { type AbortOptions, throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput, unsupportedFormat } from '../errors.ts'
import { axisKey, xyAxes } from '../inspect/describe.ts'
import type { Session } from '../inspect/inspect.ts'
import { selectedDataset } from '../inspect/selection.ts'
import type { Change } from '../programs/types.ts'
import type {
  NormalizedScientificDatasetDescriptor as Descriptor,
  ScientificAxisDescriptor,
} from '../scientific/dataset.ts'
import { mainDatasetIndex } from '../scientific/reader.ts'
import { ChoiceError } from './choice-error.ts'
import { omeAxes } from './ome-axes.ts'
import { type ConvertRecipe, holdsPlanes, isPictureFormat } from './recipe.ts'
import { change, count, listed } from './report.ts'

/** An image inside a dataset: two axes, and one index for each other axis. */
interface Plane {
  readonly dataset: number
  readonly axes: readonly [string, string]
  readonly size: readonly [number, number]
  readonly at: Readonly<Record<string, number>>
  readonly score: number
}

interface Listed {
  readonly index: number
  readonly descriptor: Descriptor
  readonly axes: readonly Axis[]
  /** Best first. Only the X/Y plane when there is one. */
  readonly planes: readonly Plane[]
}

/** An axis under the name that `inspect` shows. */
interface Axis {
  readonly key: string
  readonly axis: ScientificAxisDescriptor
}

const maximumListed = 64
const isColor = ({ components }: Descriptor) =>
  /^red,green,blue(?:,alpha)?$/u.test(components.map(({ kind }) => kind).join())
const isChannel = ({ axis }: Axis) => axis.kind === 'channel' || axis.kind === 'spectral'
const isFrame = ({ axis }: Axis) => axis.id === 'page' || axis.id === 'frame'
/** The axes that `frame` stands for. */
const isTime = (item: Axis) => isFrame(item) || item.axis.kind === 'time'

/** How likely it is that two axes show what a person wants to see. */
function pairScore(across: ScientificAxisDescriptor, down: ScientificAxisDescriptor) {
  const both = (...kinds: string[]) => kinds.includes(across.kind) && across.kind === down.kind
  if (across.id.toLowerCase() === 'x' && down.id.toLowerCase() === 'y') return 5
  if (both('space')) return 4
  if (both('reciprocal-space', 'angle', 'index')) return 3
  return across.kind === 'spectral' || down.kind === 'spectral' ? 1 : 2
}

function planesOf(descriptor: Descriptor, axes: readonly Axis[], dataset: number, all: boolean) {
  const { planeReads } = descriptor.capabilities
  const usual = xyAxes(descriptor)
  const pairs: (readonly [string, string])[] = []
  if (usual && !all) pairs.push(usual)
  // Without axis names, the first pair is the one that the reader takes for the picture.
  else if (planeReads.kind === 'ordered-axis-pairs')
    pairs.push(
      ...planeReads.pairs.slice(
        0,
        !all && axes.every(({ axis }) => axis.kind === 'index') ? 1 : undefined,
      ),
    )
  else if (planeReads.kind === 'any-axis-pair')
    for (const { axis: a } of axes) for (const { axis: b } of axes) pairs.push([a.id, b.id])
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
    // An array without axis names is stored row by row, so its last axis runs across.
    const stored = (a === axes.length - 1 ? 0.6 : 0) + (b === axes.length - 2 ? 0.3 : 0)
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
        (planeReads.kind === 'any-axis-pair' ? stored : 0),
    })
  }
  return planes.sort((a, b) => b.score - a.score)
}

const indices = (length: number) =>
  length > 5
    ? `0 to ${length - 1}`
    : listed(Array.from({ length }, (_, i) => String(i))).replace(' and ', ' or ')

// A reader can leave out an image that it cannot decode, so this does not say that there is none.
const nothingListed = () =>
  unsupportedFormat(
    'This file opens, but its reader lists no image. The pixels may be stored in a form that is not supported.',
  )

async function load(session: Session, index: number, all: boolean, options: AbortOptions) {
  const { descriptor } = await selectedDataset(session, { ...options, dataset: index })
  const axes = descriptor.axes.map((axis, i): Axis => ({ key: axisKey(axis, i), axis }))
  return { index, descriptor, axes, planes: planesOf(descriptor, axes, index, all) }
}

/** Check the indices that the recipe gives, and list the axes that still need one. */
function openAxes(recipe: ConvertRecipe, { axes }: Listed, plane: Plane) {
  const others = axes.filter(({ key }) => !plane.axes.includes(key))
  const { at = {}, channel, frame } = recipe
  for (const key of Object.keys(at))
    if (!others.some((item) => item.key === key))
      throw invalidInput(
        `Unknown axis "${key}" in "at". ${
          others.length
            ? `This image has ${listed(others.map((item) => item.key))}.`
            : 'This image has no other axes.'
        }`,
      )
  const given = (field: string, value: number | undefined, matches: (item: Axis) => boolean) => {
    if (value === undefined) return
    const [axis, ...more] = others.filter((item) => matches(item) && at[item.key] === undefined)
    if (!axis || more.length)
      throw invalidInput(`This image has no single ${field} axis. Use "at" instead of "${field}".`)
    if (value >= axis.axis.length)
      throw invalidInput(`"${field}" is ${value}. Use ${indices(axis.axis.length)}.`)
    return axis
  }
  const fixed = [given('channel', channel, isChannel), given('frame', frame, isTime)]
  for (const { key, axis } of others) {
    const index = at[key]
    if (index !== undefined && index >= axis.length)
      throw invalidInput(`"at.${key}" is ${index}. Use ${indices(axis.length)}.`)
  }
  const left = others.filter((item) => at[item.key] === undefined && !fixed.includes(item))
  const long = left.filter(({ axis }) => axis.length > 1)
  if (!holdsPlanes(recipe)) return { others, open: long, all: [] }
  // An OME file holds every plane that nobody chose, along the axes that it knows.
  const { named, rest } = omeAxes(long)
  return { others, open: rest, all: named.map(({ key }) => key) }
}

/** The recipe with every open choice filled in. */
function complete(recipe: ConvertRecipe, image: Listed, plane: Plane, many: boolean) {
  const { choose, ...rest } = recipe
  const { others, open } = openAxes(recipe, image, plane)
  const at: Record<string, number> = { ...recipe.at }
  let { channel, frame } = recipe
  for (const item of open) {
    const value = plane.at[item.key] ?? 0
    if (isChannel(item) && others.filter(isChannel).length === 1) channel = value
    else if (isFrame(item) && others.filter(isTime).length === 1) frame = value
    else at[item.key] = value
  }
  const [x, y] = xyAxes(image.descriptor) ?? []
  const usual = image.axes.filter(({ axis }) => axis.id === x || axis.id === y)
  const { components } = image.descriptor
  // A file of numbers has room for all of them.
  const component =
    components.length > 1 && !isColor(image.descriptor) && !holdsSamples(recipe)
      ? 0
      : recipe.component
  const result: ConvertRecipe = {
    ...rest,
    ...(many ? { dataset: plane.dataset } : {}),
    ...(recipe.axes || usual.length !== 2 ? { axes: plane.axes } : {}),
    ...(Object.keys(at).length ? { at } : {}),
    ...(channel === undefined ? {} : { channel }),
    ...(frame === undefined ? {} : { frame }),
    ...(component === undefined ? {} : { component: recipe.component ?? component }),
  }
  return result
}

const holdsSamples = ({ format }: ConvertRecipe) => format !== undefined && !isPictureFormat(format)

/** The first choice that the recipe leaves open, with all its answers. */
function question(
  recipe: ConvertRecipe,
  image: Listed,
  plane: Plane,
): ConstructorParameters<typeof ChoiceError> | undefined {
  const { descriptor, planes, axes } = image
  // With two axes, every pair shows the same image. The rows of the file run across.
  const flat = axes.filter(({ axis }) => axis.length > 1).length < 3
  if (!recipe.axes && !xyAxes(descriptor) && planes.length > 1 && !flat)
    return [
      'CHOOSE_PLANE',
      `Several pairs of axes can be shown. Set "axes" to the ones that run across and down, such as ${JSON.stringify(plane.axes)}.`,
      planes.slice(0, maximumListed).map(({ axes, size }) => ({ axes, size })),
    ]
  const open = openAxes(recipe, image, plane).open.filter((item) => !isFrame(item))
  if (open.length)
    return [
      'CHOOSE_PLANE',
      `This image has more than one plane. Set ${listed(
        open.map(({ key, axis }) => `"at.${key}" to ${indices(axis.length)}`),
      )}.`,
      open.map(({ key, axis }) => ({ axis: key, length: axis.length })),
    ]
  const { components } = descriptor
  if (
    recipe.component === undefined &&
    components.length > 1 &&
    !isColor(descriptor) &&
    !holdsSamples(recipe)
  )
    return [
      'CHOOSE_COMPONENT',
      `Each pixel holds ${components.length} values that are not colors. Set "component" to ${indices(components.length)}.`,
      components.slice(0, maximumListed).map(({ kind }, component) => ({ component, kind })),
    ]
  return undefined
}

function droppedParts(total: number, recipe: ConvertRecipe, image: Listed, plane: Plane) {
  const { others, all } = openAxes(recipe, image, plane)
  const long = others.filter(({ key, axis }) => axis.length > 1 && !all.includes(key))
  const frames = long.filter(isFrame)
  const planes = long.filter((item) => !isFrame(item))
  const changes: Change[] = []
  if (total > 1)
    changes.push(
      change(
        'DATASETS_DROPPED',
        `The file has ${count(total)} images. The output holds image ${plane.dataset}.`,
      ),
    )
  if (planes.length)
    changes.push(
      change(
        'PLANES_DROPPED',
        `The image has ${listed(planes.map(({ key, axis }) => `${count(axis.length)} steps along ${key}`))}. The output holds one plane.`,
      ),
    )
  for (const { key, axis } of frames)
    changes.push(
      change(
        'FRAMES_DROPPED',
        `The file has ${count(axis.length)} frames. The output holds frame ${recipe.frame ?? recipe.at?.[key] ?? 0}.`,
      ),
    )
  return changes
}

/**
 * Settle which plane of the file the recipe means, from the headers. A slide gives its scan and an
 * animation its first frame. Every other open choice is an error that lists the answers, unless the
 * recipe asks for the suggested one.
 */
export async function chooseImage(
  session: Session,
  recipe: ConvertRecipe,
  options: AbortOptions,
): Promise<{
  readonly recipe: ConvertRecipe
  readonly changes: readonly Change[]
  /** Axes whose planes all go into the output. */
  readonly all?: readonly string[]
}> {
  const { opened } = session
  const document = opened.kind === 'native' ? opened.document : await opened.native?.open()
  if (!document) {
    const { choose, ...rest } = recipe
    return { recipe: rest, changes: [] }
  }
  const total = document.datasets.length
  if (!total) throw nothingListed()
  if (recipe.dataset !== undefined && recipe.dataset >= total)
    throw invalidInput(
      total === 1
        ? 'This file has one image. Set "dataset" to 0 or leave it out.'
        : `"dataset" is ${recipe.dataset}. This file has ${total} images. Use ${indices(total)}.`,
    )
  // A slide has a scan next to pictures of its label and of the whole glass.
  let dataset = recipe.dataset ?? mainDatasetIndex(document.datasets)
  let pictures = total
  let images: Listed[] = []
  if (dataset !== undefined) images.push(await load(session, dataset, !!recipe.axes, options))
  else
    for (let index = 0; index < Math.min(total, maximumListed); index++) {
      throwIfAborted(options.signal)
      try {
        images.push(await load(session, index, !!recipe.axes, options))
      } catch {
        // One damaged image does not hide the others.
        throwIfAborted(options.signal)
      }
    }
  let image: Listed | undefined
  let plane: Plane | undefined
  const beside = (index: number) => {
    const entry = document.datasets[index]
    return entry !== undefined && 'role' in entry && (entry.role ?? 'main') !== 'main'
  }
  const alone = images.every(({ index }) => beside(index))
  if (dataset === undefined && images.length === total) {
    // Lines of values, such as the coordinates of a map, often lie next to the only image.
    const flat = images.filter(
      ({ index, planes: [best] }) => !beside(index) && best && Math.min(...best.size) > 1,
    )
    if (flat.length === 1) {
      dataset = flat[0]?.index
      images = flat
      pictures = 1
    }
  }
  for (const item of images) {
    // Nobody wants the label or the thumbnail of a file that also has a picture.
    if (dataset === undefined && !alone && beside(item.index)) continue
    const { axes } = recipe
    const [best] = axes
      ? item.planes.filter((p) => p.axes[0] === axes[0] && p.axes[1] === axes[1])
      : item.planes
    if (best && (!plane || best.score > plane.score)) {
      image = item
      plane = best
    }
  }
  if (!image || !plane) {
    const [first] = images
    if (recipe.axes && first?.planes.length)
      throw invalidInput(
        `"axes" ${JSON.stringify(recipe.axes)} is not a plane of this image. Its axes are ${listed(first.axes.map(({ key }) => key))}.`,
      )
    const long = first?.axes.filter(({ axis }) => axis.length > 1).length ?? 0
    throw long < 2
      ? new ImageError(
          'NOT_AN_IMAGE',
          'This file holds single values or one line of values, not an image.',
        )
      : nothingListed()
  }
  const asked: ConstructorParameters<typeof ChoiceError> | undefined =
    dataset === undefined
      ? [
          'CHOOSE_DATASET',
          `This file has ${count(total)} images. Set "dataset" to ${indices(total)}.`,
          images.map(({ index, planes: [best] }) => ({
            dataset: index,
            ...(best ? { size: best.size } : {}),
            axes: Object.fromEntries(
              (images.find((item) => item.index === index)?.axes ?? [])
                .filter(({ key, axis }) => axis.length > 1 && !best?.axes.includes(key))
                .map(({ key, axis }) => [key, axis.length]),
            ),
          })),
        ]
      : question(recipe, image, plane)
  const finished = complete(recipe, image, plane, total > 1)
  if (asked && recipe.choose !== 'suggested') {
    const [code, message, choices] = asked
    throw new ChoiceError(code, message, choices, finished)
  }
  const { components } = image.descriptor
  if (finished.component !== undefined && finished.component >= components.length)
    throw invalidInput(`"component" is ${finished.component}. Use ${indices(components.length)}.`)
  const changes = droppedParts(pictures, finished, image, plane)
  if (asked) {
    const { dataset, axes, at = {}, channel, component } = finished
    const used = Object.entries({ dataset, ...at, channel, component }).flatMap(([key, value]) =>
      value === undefined ? [] : [`${key} ${value}`],
    )
    changes.unshift(
      change(
        asked[0] === 'CHOOSE_DATASET' ? 'DATASETS_DROPPED' : 'PLANES_DROPPED',
        `Nothing was chosen, so the suggested image was used: ${listed([...(axes ? [`axes ${axes.join(' and ')}`] : []), ...used])}.`,
      ),
    )
  }
  return { recipe: finished, changes, all: openAxes(finished, image, plane).all }
}
